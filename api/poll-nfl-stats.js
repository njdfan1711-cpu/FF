// Vercel serverless function: /api/poll-nfl-stats
//
// Called every 30 seconds by Supabase pg_cron (see database/02_cron_and_realtime.sql), but only
// while games are on or about to start. It:
//   1. checks whether any game is live / about to start / still waiting on final stats,
//   2. if so, refreshes the scoreboard and pulls box scores for live and just-finished games,
//   3. writes ONLY rows that actually changed, so Realtime clients aren't spammed with no-op updates.
//
// Environment variables (Vercel -> Project -> Settings -> Environment Variables):
//   POLL_SECRET                 shared secret; the cron job sends it in the x-poll-secret header
//   SUPABASE_SERVICE_ROLE_KEY   server-only key. NEVER give this a VITE_ prefix.
//   VITE_SUPABASE_URL           already set for the website; reused here (or set SUPABASE_URL)

import { createClient } from '@supabase/supabase-js'
import { fetchGameStats, fetchScoreboard, STAT_KEYS } from '../server/espn.js'

const IDLE_REFRESH_MIN = 30   // on quiet days, refresh the scoreboard only this often
const PRE_GAME_LEAD_MIN = 10  // start polling this long before kickoff
const LOOKBACK_HOURS = 48     // how far back an unfinished game is still worth resolving

function check(res, what) {
  if (res.error) throw new Error(`${what}: ${res.error.message}`)
  return res.data
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })

  const secret = process.env.POLL_SECRET
  if (!secret || req.headers['x-poll-secret'] !== secret) {
    return res.status(401).json({ error: 'unauthorized' })
  }

  let body = req.body
  if (typeof body === 'string') { try { body = JSON.parse(body) } catch { body = {} } }
  body = body && typeof body === 'object' ? body : {}

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    return res.status(500).json({ error: 'Missing SUPABASE_SERVICE_ROLE_KEY or project URL in Vercel environment variables' })
  }
  const sb = createClient(url, key, { auth: { persistSession: false } })

  try {
    return res.status(200).json(await run(sb, body))
  } catch (e) {
    console.error(e)
    return res.status(500).json({ error: String(e?.message || e) })
  }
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
  const gameRows = games.filter(gameChanged).map((g) => ({ ...g, updated_at: iso(now) }))
  if (gameRows.length) {
    check(await sb.from('nfl_games').upsert(gameRows, { onConflict: 'id' }), 'upsert games')
  }
  check(await sb.from('poll_state').update({ last_scoreboard_at: iso(now) }).eq('id', 1), 'update poll_state')

  // --- 4. Pull box scores for live games and games that just finished ----------------
  const needStats = games.filter((g) =>
    g.status === 'in' ||
    (g.status === 'post' && (force || !existingGames.get(g.id)?.stats_final)))

  const results = await Promise.allSettled(needStats.map((g) => pullGame(sb, g, now)))
  let rowsChanged = 0
  const errors = []
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') rowsChanged += r.value
    else errors.push(`game ${needStats[i].id}: ${r.reason?.message || r.reason}`)
  })
  if (errors.length) console.error(errors.join('\n'))

  return {
    mode: force ? 'forced' : 'active',
    gamesSeen: games.length,
    gamesChanged: gameRows.length,
    boxScoresPulled: needStats.length,
    statRowsChanged: rowsChanged,
    errors,
  }
}

/** Pull one game's box score; write players + changed stat rows; mark final when the game is over. */
async function pullGame(sb, g, now) {
  const { players, stats } = await fetchGameStats(g.id)
  const stamp = new Date(now).toISOString()

  if (players.length) {
    check(await sb.from('players').upsert(
      players.map((p) => ({ ...p, updated_at: stamp })), { onConflict: 'id' }), 'upsert players')
  }

  const existing = new Map(
    (check(await sb.from('player_game_stats').select('*').eq('game_id', g.id), 'read existing stats') || [])
      .map((r) => [r.player_id, r]),
  )
  const changed = stats
    .filter((s) => {
      const o = existing.get(s.player_id)
      return !o || STAT_KEYS.some((k) => o[k] !== s[k])
    })
    .map((s) => ({ ...s, game_id: g.id, updated_at: stamp }))

  if (changed.length) {
    check(await sb.from('player_game_stats').upsert(changed, { onConflict: 'game_id,player_id' }), 'upsert stats')
  }

  // Only mark final if the game is over AND we actually got a box score for it.
  if (g.status === 'post' && stats.length > 0) {
    check(await sb.from('nfl_games').update({ stats_final: true }).eq('id', g.id), 'mark final')
  }
  return changed.length
}
