// Builds the health report shown on the status page, in the in-app banner, and to uptime monitors.
// The database does the thinking (stats_freshness, database file 32); this turns its answer into plain statuses.

const LIVE = {
  idle: { status: 'operational', detail: 'No games being tracked right now' },
  ok: { status: 'operational', detail: 'Updating normally' },
  delayed: { status: 'degraded', detail: 'Running a few minutes behind' },
  down: { status: 'outage', detail: 'Not updating' },
}

export async function healthReport(sb, now = Date.now()) {
  const components = [{ id: 'app', name: 'App and website', status: 'operational', detail: 'Responding' }]
  let liveStats = { state: 'unknown' }

  try {
    const { data, error } = await sb.rpc('stats_freshness')
    if (error) throw new Error(error.message)
    const f = data || {}
    components.push({ id: 'database', name: 'Database', status: 'operational', detail: 'Responding' })
    const l = LIVE[f.state] || { status: 'degraded', detail: 'Unknown' }
    components.push({ id: 'live-stats', name: 'Live stats', status: l.status, detail: l.detail })
    liveStats = { state: f.state, liveGames: f.live_games ?? 0, watching: f.watching ?? 0, lastUpdate: f.last_update ?? null, ageSeconds: f.age_seconds ?? null }
  } catch (e) {
    components.push({ id: 'database', name: 'Database', status: 'outage', detail: 'Not responding' })
    components.push({ id: 'live-stats', name: 'Live stats', status: 'unknown', detail: 'Cannot check while the database is unreachable' })
  }

  const rank = { operational: 0, unknown: 1, degraded: 1, outage: 2 }
  const worst = components.reduce((w, c) => Math.max(w, rank[c.status] ?? 1), 0)
  return {
    overall: worst === 0 ? 'operational' : worst === 1 ? 'degraded' : 'outage',
    components,
    liveStats,
    checkedAt: new Date(now).toISOString(),
  }
}
