// Shared poller logic (used by api/poll-nfl-stats.js on a schedule and by api/admin.js on demand).
//   1. checks whether any game is live / about to start / still waiting on final stats,
//   2. if so, refreshes the scoreboard and pulls box scores for live and just-finished games,
//   3. writes ONLY rows that actually changed, so Realtime clients aren't spammed with no-op updates.

import { fetchGameStats, fetchScoreboard, STAT_KEYS } from './espn.js'
import { refreshInjuries } from './sync.js'

const IDLE_REFRESH_MIN = 30   // on quiet days, refresh the scoreboard only this often
const PRE_GAME_LEAD_MIN = 10  // start polling this long before kickoff
const INJURY_REFRESH_MIN = 60 // injury flags (Q / D / O / IR / SUSP) are refreshed at most this often
const FINAL_SETTLE_MIN = 20 // after a game ends, keep re-pulling its box score this long before locking it as final (ESPN fills in late)
const LOOKBACK_HOURS = 48     // how far back an unfinished game is still worth resolving

function check(res, what) {
  if (res.error) throw new Error(`${what}: ${res.error.message}`)
  return res.data
}

export async function run(sb, body = {}, now = Date.now()) {
  const force = body.force === true
  const iso = (ms) => new Date(ms).toISOString()

  // --- 1. Is anything live, about to start, or waiting on final stats? ---------------
  // Games from the last 48h that haven't had final stats pulled, up to 10 min from now.
  const recent = check(
    await sb.from('nfl_games')
      .select('id,season,season_type,week,status,stats_final,kickoff_time')
      .eq('stats_final', false)
      .gte('kickoff_time', iso(now - LOOKBACK_HOURS * 3600e3))
      .lte('kickoff_time', iso(now + PRE_GAME_LEAD_MIN * 60e3)),
    'check unresolved games',
  ) || []
  const unresolved = recent.filter((g) =>
    g.status === 'in' || g.status === 'post' ||
    (g.status === 'pre' && Date.parse(g.kickoff_time) >= now - 6 * 3600e3))

  if (!force && unresolved.length === 0) {
    const ps = check(
      await sb.from('poll_state').select('last_scoreboard_at').eq('id', 1).maybeSingle(),
      'read poll_state',
    )
    const last = ps?.last_scoreboard_at ? Date.parse(ps.last_scoreboard_at) : 0
    if (now - last < IDLE_REFRESH_MIN * 60e3) return { mode: 'idle', skipped: true }
  }

  // --- 2. Refresh the scoreboard (current week, or the week you asked for) ------------
  const games = body.week
    ? await fetchScoreboard({ year: body.year, seasontype: body.seasontype ?? 2, week: body.week })
    : await fetchScoreboard()
  const seen = new Set(games.map((g) => g.id))

  // A game we were tracking may have dropped off the "current week" scoreboard
  // (e.g. Monday night finishing after ESPN rolls the week). Fetch its week explicitly.
  const staleWeeks = new Map()
  for (const u of unresolved) {
    if (!seen.has(u.id)) {
      staleWeeks.set(`${u.season}-${u.season_type}-${u.week}`,
        { year: u.season, seasontype: u.season_type, week: u.week })
    }
  }
  for (const w of staleWeeks.values()) {
    for (const g of await fetchScoreboard(w)) {
      if (!seen.has(g.id)) { seen.add(g.id); games.push(g) }
    }
  }

  // --- 3. Upsert only games whose data changed ---------------------------------------
  const existingGames = new Map(
    (check(await sb.from('nfl_games').select('*').in('id', games.map((g) => g.id)), 'read existing games') || [])
      .map((r) => [r.id, r]),
  )
  const gameChanged = (g) => {
    const o = existingGames.get(g.id)
    return !o ||
      o.status !== g.status || o.status_detail !== g.status_detail ||
      o.period !== g.period || o.clock !== g.clock ||
      o.home_score !== g.home_score || o.away_score !== g.away_score ||
      o.week !== g.week || Date.parse(o.kickoff_time) !== Date.parse(g.kickoff_time)
  }
  // a finished game is only "settled" once its status has been unchanged for a while
  const settled = (g) => {
    const o = existingGames.get(g.id)
    if (!o || o.status !== 'post' || gameChanged(g)) return false
    const t = Date.parse(o.updated_at)
    return !Number.isFinite(t) || now - t >= FINAL_SETTLE_MIN * 60e3
  }
  const gameRows = games.filter(gameChanged).map((g) => ({ ...g, updated_at: iso(now) }))
  if (gameRows.length) {
    check(await sb.from('nfl_games').upsert(gameRows, { onConflict: 'id' }), 'upsert games')
  }
  check(await sb.from('poll_state').update({ last_scoreboard_at: iso(now) }).eq('id', 1), 'update poll_state')

  // --- 4. Pull box scores for live games and games that just finished ----------------
  const needStats = games.filter((g) =>
    g.status === 'in' ||
    (g.status === 'post' && (force || !existingGames.get(g.id)?.stats_final)))

  const results = await Promise.allSettled(needStats.map((g) => pullGame(sb, g, now, force || settled(g))))
  let rowsChanged = 0
  const errors = []
  const warnings = []
  const notes = [] // information only (warnings that start with "NOTE:"), nothing to fix
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      rowsChanged += r.value.changed
      for (const w of r.value.warnings) {
        if (w.startsWith('NOTE: ')) notes.push(`game ${needStats[i].id}: ${w.slice(6)}`)
        else warnings.push(`game ${needStats[i].id}: ${w}`)
      }
    } else {
      errors.push(`game ${needStats[i].id}: ${r.reason?.message || r.reason}`)
    }
  })
  // --- 5. Injury / suspension flags: at most once an hour, and never allowed to break scoring ---
  if (!force) {
    try {
      const ps = check(await sb.from('poll_state').select('last_injuries_at').eq('id', 1).maybeSingle(), 'read injury time')
      const last = ps?.last_injuries_at ? Date.parse(ps.last_injuries_at) : 0
      if (now - last >= INJURY_REFRESH_MIN * 60e3) await refreshInjuries(sb, now)
    } catch (e) {
      warnings.push(`injury flags not refreshed: ${e?.message || e}`)
    }
  }
  if (errors.length) console.error(errors.join('\n'))

  return {
    mode: force ? 'forced' : 'active',
    gamesSeen: games.length,
    gamesChanged: gameRows.length,
    boxScoresPulled: needStats.length,
    statRowsChanged: rowsChanged,
    errors,
    warnings,
    notes,
  }
}

/** Pull one game's box score; write players + changed stat rows; mark final when the game is over. */
async function pullGame(sb, g, now, canFinalize) {
  // each side's kicker from our player list, as a backup if ESPN's box score leaves him out
  const knownKickers = {}
  const abbrs = [g.home_abbr, g.away_abbr].filter(Boolean)
  if (abbrs.length) {
    const ks = check(await sb.from('players').select('id,nfl_team').eq('position', 'K').in('nfl_team', abbrs), 'read kickers') || []
    for (const k of ks) knownKickers[k.nfl_team] ??= k.id
  }
  const lookupPositions = async (ids) => {
    const map = {}
    for (let i = 0; i < ids.length; i += 150) {
      const rows = check(await sb.from('players').select('id,position').in('id', ids.slice(i, i + 150)), 'read positions') || []
      for (const r of rows) map[r.id] = r.position
    }
    return map
  }
  const { players, stats, warnings } = await fetchGameStats(g.id, knownKickers, lookupPositions)
  const stamp = new Date(now).toISOString()

  if (players.length) {
    check(await sb.from('players').upsert(
      players.map((p) => ({ ...p, updated_at: stamp })), { onConflict: 'id' }), 'upsert players')
  }

  const existing = new Map(
    (check(await sb.from('player_game_stats').select('*').eq('game_id', g.id), 'read existing stats') || [])
      .map((r) => [r.player_id, r]),
  )
  const teamOf = new Map(players.map((p) => [p.id, p.nfl_team]))
  for (const s of stats) s.team = teamOf.get(s.player_id) ?? null
  const changed = stats
    .filter((s) => {
      const o = existing.get(s.player_id)
      return !o || o.team !== s.team || STAT_KEYS.some((k) => o[k] !== s[k])
    })
    .map((s) => ({ ...s, game_id: g.id, updated_at: stamp }))

  if (changed.length) {
    check(await sb.from('player_game_stats').upsert(changed, { onConflict: 'game_id,player_id' }), 'upsert stats')
  }

  // Only mark final if the game is over, we got a box score, and it has had time to settle (ESPN often fills in defense stats late).
  if (g.status === 'post' && stats.length > 0 && canFinalize) {
    check(await sb.from('nfl_games').update({ stats_final: true }).eq('id', g.id), 'mark final')
  }
  return { changed: changed.length, warnings }
}
