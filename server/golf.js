// PGA Tour schedule, fields and hole-by-hole results from ESPN's free (unofficial) golf feed.
const BASE = 'https://site.api.espn.com/apis/site/v2/sports/golf/pga/scoreboard'
const MAJOR = /^(masters tournament|the masters|pga championship|u\.s\. open|the open|the open championship|open championship)$/i
const HOUR = 3600e3

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`ESPN golf feed returned ${res.status}`)
  return res.json()
}

export function parseEvent(e, season) {
  const start = Date.parse(e.date)
  const end = e.endDate ? Date.parse(e.endDate) : start + 3 * 24 * HOUR
  return {
    id: String(e.id),
    season: e.season?.year ?? season,
    name: e.name,
    lock_at: new Date(start).toISOString(),
    end_at: new Date(end).toISOString(),
    status: e.status?.type?.state || e.competitions?.[0]?.status?.type?.state || 'pre',
    is_major: MAJOR.test(String(e.name).trim()),
  }
}

// score against par for one hole: "-1", "E", "+2"
function holeToPar(h) {
  const d = h?.scoreType?.displayValue
  if (d === 'E') return 0
  if (d != null && Number.isFinite(Number(d))) return Number(d)
  if (h?.par && h?.value) return h.value - h.par
  return null
}

function countHoles(rounds) {
  const s = { albatross: 0, eagle: 0, birdie: 0, par: 0, bogey: 0, double_bogey: 0, triple_plus: 0, hole_in_one: 0, bogey_free_round: 0, birdie_streak: 0 }
  for (const r of rounds) {
    const holes = [...(r.linescores || [])].filter((h) => h.value > 0)
    let streak = 0, streaked = false, clean = true
    // streaks follow the order given by the feed
    for (const h of holes) {
      const d = holeToPar(h)
      if (d === null) continue
      if (h.value === 1) s.hole_in_one++
      if (d <= -3) s.albatross++
      else if (d === -2) s.eagle++
      else if (d === -1) s.birdie++
      else if (d === 0) s.par++
      else if (d === 1) s.bogey++
      else if (d === 2) s.double_bogey++
      else s.triple_plus++
      if (d > 0) clean = false
      streak = d < 0 ? streak + 1 : 0
      if (streak >= 3) streaked = true
    }
    if (clean && holes.length === 18) s.bogey_free_round++
    if (streaked) s.birdie_streak++
  }
  return s
}

const toParNumber = (v) => (v === 'E' ? 0 : Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : null)

/** One row per golfer. Cut / withdrawal are worked out from how many rounds each golfer completed. */
export function parseResults(event) {
  const state = event.status?.type?.state || event.competitions?.[0]?.status?.type?.state || 'pre'
  const list = (event.competitions?.[0]?.competitors || []).filter((c) => c.athlete?.displayName) // skips team events
  const rows = list.map((c) => {
    const rounds = (c.linescores || []).filter((r) => r.period >= 1 && r.period <= 4)
    const played = rounds.filter((r) => (r.linescores || []).some((h) => h.value > 0) || r.value > 0)
    const complete = rounds.filter((r) => (r.linescores || []).filter((h) => h.value > 0).length === 18 || (!r.linescores?.length && r.value >= 55)).length
    return { id: String(c.id ?? c.athlete.id), name: c.athlete.displayName, order: c.order, to_par: toParNumber(c.score?.displayValue ?? c.score), rounds, played: played.length, complete }
  })
  const deepest = Math.max(0, ...rows.map((r) => r.played))
  // judged once round 4 starts (or play ends): during round 3 some golfers who made the cut have not teed off yet
  const weekendOver = deepest >= 4 || (state === 'post' && deepest >= 3)
  const made = (r) => weekendOver && r.played >= 3
  return rows.map((r) => {
    const stats = countHoles(r.rounds)
    stats.missed_cut = weekendOver && r.played === 2 && r.complete === 2 ? 1 : 0
    stats.withdrew = state !== 'pre' && ((deepest >= 2 && r.complete < 2 && (weekendOver || state === 'post') && r.played > 0)) ? 1 : 0
    stats.made_cut = made(r) ? 1 : 0
    let position = null
    if (r.played && r.to_par !== null && !stats.missed_cut && !stats.withdrew) {
      position = r.order === 1 ? 1 : 1 + rows.filter((o) => o.to_par !== null && (deepest < 3 || o.played >= 3) && o.to_par < r.to_par).length
      if (position === 1 && r.order !== 1 && state === 'post') position = 2 // lost a playoff
    }
    // finishing bonuses only once the tournament is over; only the best tier counts
    if (state === 'post' && position) {
      if (position === 1) stats.win = 1
      else if (position <= 5) stats.top5 = 1
      else if (position <= 10) stats.top10 = 1
      else if (position <= 25) stats.top25 = 1
    }
    return { player_id: r.id, name: r.name, position, to_par: r.to_par, stats }
  })
}

function check(res, what) {
  if (res.error) throw new Error(`${what}: ${res.error.message}`)
  return res.data
}

const ymd = (ms) => new Date(ms).toISOString().slice(0, 10).replaceAll('-', '')

async function syncSchedule(sb, now) {
  const year = new Date(now).getUTCFullYear()
  const rows = []
  for (const y of [year, year + 1]) {
    let data
    try { data = await getJson(`${BASE}?dates=${y}`) } catch (e) { if (y === year) throw e; continue }
    for (const e of data.events || []) rows.push(parseEvent(e, y))
    // calendar lists tournaments that have no leaderboard yet
    for (const c of data.leagues?.[0]?.calendar || []) {
      if (c.id && c.startDate && !rows.some((r) => r.id === String(c.id))) {
        rows.push(parseEvent({ id: c.id, name: c.label, date: c.startDate, endDate: c.endDate }, y))
      }
    }
  }
  if (!rows.length) throw new Error('ESPN returned no golf tournaments')
  const have = new Set((check(await sb.from('golf_events').select('id'), 'read events') || []).map((r) => r.id))
  const fresh = [...new Map(rows.map((r) => [r.id, r])).values()]
  const add = fresh.filter((r) => !have.has(r.id))
    .map((r) => (Date.parse(r.end_at) < now - 7 * 24 * HOUR ? { ...r, status: 'post', final: true } : { ...r, final: false }))
  if (add.length) check(await sb.from('golf_events').insert(add), 'add events')
  // keep dates current for tournaments not yet started
  for (const r of fresh.filter((r) => have.has(r.id) && Date.parse(r.lock_at) > now)) {
    check(await sb.from('golf_events').update({ name: r.name, lock_at: r.lock_at, end_at: r.end_at, season: r.season }).eq('id', r.id).eq('status', 'pre'), 'update event')
  }
  return fresh.length
}

async function syncEvent(sb, row, now) {
  const data = await getJson(`${BASE}?dates=${ymd(Date.parse(row.lock_at))}`)
  const event = (data.events || []).find((e) => String(e.id) === row.id)
  const patch = { synced_at: new Date(now).toISOString() }
  let count = 0
  if (event) {
    const results = parseResults(event)
    count = results.length
    patch.status = parseEvent(event, row.season).status
    if (count) {
      check(await sb.from('golf_players').upsert(results.map((r) => ({ id: r.player_id, name: r.name }))), 'save golfers')
      check(await sb.from('golf_results').upsert(results.map(({ name, ...r }) => ({ ...r, event_id: row.id }))), 'save results')
    }
    // keep correcting for a day after play ends, then lock
    if (patch.status === 'post' && now > Date.parse(row.end_at) + 36 * HOUR) patch.final = true
    patch.note = count ? `${count} golfers from the feed` : 'Field not published yet'
  } else {
    patch.note = 'Not in the feed yet'
    if (now > Date.parse(row.end_at) + 7 * 24 * HOUR) patch.final = true
  }
  check(await sb.from('golf_events').update(patch).eq('id', row.id), 'update event')
  return count
}

export async function runGolf(sb, now = Date.now()) {
  const state = check(await sb.from('golf_state').select('*').eq('id', 1).single(), 'read golf_state')
  if (state.last_run && now - Date.parse(state.last_run) < 55e3) return { skipped: 'recent' }
  check(await sb.from('golf_state').update({ last_run: new Date(now).toISOString() }).eq('id', 1), 'mark run')
  try {
    if (!state.schedule_at || now - Date.parse(state.schedule_at) > 12 * HOUR) {
      await syncSchedule(sb, now)
      check(await sb.from('golf_state').update({ schedule_at: new Date(now).toISOString() }).eq('id', 1), 'mark schedule')
    }
    const all = check(await sb.from('golf_events').select('*').eq('final', false).order('lock_at'), 'read events') || []
    const age = (e) => (e.synced_at ? now - Date.parse(e.synced_at) : Infinity)
    const live = all.filter((e) => Date.parse(e.lock_at) <= now && age(e) > (now < Date.parse(e.end_at) + 12 * HOUR ? 4 * 60e3 : 6 * HOUR))
    const upcoming = all.filter((e) => Date.parse(e.lock_at) > now && Date.parse(e.lock_at) < now + 8 * 24 * HOUR && age(e) > HOUR)
    // a few per run keeps each call short; the rest follow on later runs
    const todo = [...upcoming, ...live.sort((a, b) => age(b) - age(a))].slice(0, 3)
    // a new install has no golfer names yet, so borrow them from recent tournaments
    const { count } = await sb.from('golf_players').select('id', { count: 'exact', head: true })
    if ((count || 0) < 150) {
      const year = new Date(now).getUTCFullYear()
      const names = new Map()
      // early in January this year has nothing yet, so look at last year too
      for (const y of [year - 1, year]) {
        const data = await getJson(`${BASE}?dates=${y}`)
        for (const e of data.events || []) for (const r of parseResults(e)) names.set(r.player_id, { id: r.player_id, name: r.name })
      }
      if (names.size) check(await sb.from('golf_players').upsert([...names.values()]), 'seed golfers')
    }
    for (const e of todo) await syncEvent(sb, e, now)
    check(await sb.from('golf_state').update({ message: null }).eq('id', 1), 'clear message')
    return { updated: todo.length }
  } catch (e) {
    await sb.from('golf_state').update({ message: String(e.message || e) }).eq('id', 1)
    throw e
  }
}
