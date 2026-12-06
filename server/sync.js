// One-off loaders the commissioner triggers from the app (api/admin.js):
//   syncPlayers  - every team's fantasy-relevant roster + a "D/ST" row per team (the draftable player pool)
//   syncSchedule - the whole regular-season NFL schedule (so weeks can be detected as finished)

import { defId, defName, fetchInjuries, fetchRoster, fetchRosterInjuries, fetchScoreboard, fetchTeams } from './espn.js'

function check(res, what) {
  if (res.error) throw new Error(`${what}: ${res.error.message}`)
  return res.data
}

const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n))

export async function syncPlayers(sb, now = Date.now()) {
  const teams = await fetchTeams()
  if (teams.length === 0) throw new Error('ESPN returned no teams')
  const stamp = new Date(now).toISOString()

  const results = await Promise.allSettled(teams.map((t) => fetchRoster(t.id, t.abbr)))
  const errors = []
  const rows = new Map()
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') for (const p of r.value) rows.set(p.id, { ...p, updated_at: stamp })
    else errors.push(`${teams[i].abbr}: ${r.reason?.message || r.reason}`)
  })
  for (const t of teams) {
    rows.set(defId(t.abbr), {
      id: defId(t.abbr), full_name: defName(t.name), position: 'DEF', nfl_team: t.abbr, updated_at: stamp,
    })
  }

  const all = [...rows.values()]
  for (const part of chunk(all, 400)) {
    check(await sb.from('players').upsert(part, { onConflict: 'id' }), 'upsert players')
  }
  return { teams: teams.length, players: all.length - teams.length, defenses: teams.length, errors }
}

export async function syncSchedule(sb, year) {
  if (!year) throw new Error('Enter a season year')
  const weeks = Array.from({ length: 18 }, (_, i) => i + 1)
  const results = await Promise.allSettled(weeks.map((w) => fetchScoreboard({ year, seasontype: 2, week: w })))
  const errors = []
  const games = new Map()
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') for (const g of r.value) games.set(g.id, g)
    else errors.push(`week ${weeks[i]}: ${r.reason?.message || r.reason}`)
  })
  const list = [...games.values()]
  if (list.length === 0) throw new Error(`ESPN returned no games for ${year}. ${errors.join('; ')}`)

  const existing = new Map()
  for (const part of chunk(list.map((g) => g.id), 100)) {
    for (const r of check(await sb.from('nfl_games').select('id,status,kickoff_time,week').in('id', part), 'read games') || []) {
      existing.set(r.id, r)
    }
  }

  // add games we've never seen; for games that haven't started, keep kickoff times current;
  // never overwrite a game that is live or finished (the poller owns those)
  const toWrite = list.filter((g) => {
    const o = existing.get(g.id)
    return !o || (o.status === 'pre' && (Date.parse(o.kickoff_time) !== Date.parse(g.kickoff_time) || o.week !== g.week))
  })
  for (const part of chunk(toWrite, 200)) {
    check(await sb.from('nfl_games').upsert(part.map((g) => ({ ...g, updated_at: new Date().toISOString() })), { onConflict: 'id' }), 'upsert games')
  }
  return { year, gamesFound: list.length, written: toWrite.length, errors }
}

/**
 * Refreshes the red-pill flags (Q / D / O / IR / PUP / SUSP) from ESPN's injury report.
 * Players who are no longer on the report are cleared. If ESPN returns nothing at all, nothing is changed.
 */
export async function refreshInjuries(sb, now = Date.now()) {
  const stamp = new Date(now).toISOString()
  const notes = []

  // 1. ESPN's league-wide injury report (one request)
  let list = []
  let source = 'injury report'
  try {
    const r = await fetchInjuries()
    list = r.list
    if (!list.some((x) => x.status)) notes.push(`injury report gave nothing usable (${r.shape})`)
  } catch (e) {
    notes.push(`injury report failed (${e?.message || e})`)
  }
  // 2. If that gave nothing, read the flags off every team's roster instead (32 requests)
  if (!list.some((x) => x.status)) {
    try {
      const r = await fetchRosterInjuries()
      list = r.list
      source = `team rosters (${r.rosters} read)`
      if (!list.some((x) => x.status)) notes.push(`rosters gave nothing usable (${r.rosters} rosters read, ${list.length} players)`)
    } catch (e) {
      notes.push(`rosters failed (${e?.message || e})`)
    }
  }
  if (!list.some((x) => x.status)) {
    throw new Error(`No injury data could be read from ESPN, so nothing was changed. ${notes.join('; ')}`)
  }

  const flagged = new Map(list.filter((x) => x.status).map((x) => [x.id, x]))
  const ids = [...flagged.keys()]

  const have = []
  for (const part of chunk(ids, 150)) {
    have.push(...(check(await sb.from('players').select('id,full_name,position,nfl_team').in('id', part), 'read players') || []))
  }
  const rows = have.map((p) => ({ ...p, injury_status: flagged.get(p.id).status, injury_note: flagged.get(p.id).note, injury_comment: flagged.get(p.id).comment ?? null, updated_at: stamp }))
  for (const part of chunk(rows, 300)) {
    check(await sb.from('players').upsert(part, { onConflict: 'id' }), 'save injury flags')
  }

  const current = check(await sb.from('players').select('id').not('injury_status', 'is', null), 'read flagged players') || []
  const stale = current.map((r) => r.id).filter((id) => !flagged.has(id))
  for (const part of chunk(stale, 150)) {
    check(await sb.from('players').update({ injury_status: null, injury_note: null, injury_comment: null, updated_at: stamp }).in('id', part), 'clear injury flags')
  }
  check(await sb.from('poll_state').update({ last_injuries_at: stamp }).eq('id', 1), 'record injury refresh')

  const count = (code) => rows.filter((r) => r.injury_status === code).length
  return {
    source, reportEntries: list.length, flagged: rows.length, cleared: stale.length,
    notInPlayerPool: ids.length - have.length,
    questionable: count('Q'), doubtful: count('D'), out: count('O'),
    injuredReserve: count('IR'), pup: count('PUP'), suspended: count('SUSP'),
    warnings: notes,
  }
}
