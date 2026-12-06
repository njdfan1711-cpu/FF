// Read-only health check for live scoring, used by the commissioner's "Live data check" (api/admin.js).

function check(res, what) {
  if (res.error) throw new Error(`${what}: ${res.error.message}`)
  return res
}

const ago = (ms) => {
  const m = Math.round(ms / 60000)
  if (m < 1) return 'less than a minute ago'
  if (m < 90) return `${m} minutes ago`
  const h = Math.round(m / 6) / 10
  return h < 48 ? `${h} hours ago` : `${Math.round(h / 24)} days ago`
}

export async function liveStatus(sb, now = Date.now()) {
  const iso = (ms) => new Date(ms).toISOString()
  const ps = check(await sb.from('poll_state').select('*').eq('id', 1).maybeSingle(), 'read poll_state').data || {}
  const lastPoll = ps.last_scoreboard_at ? Date.parse(ps.last_scoreboard_at) : null
  const lastInj = ps.last_injuries_at ? Date.parse(ps.last_injuries_at) : null

  const games = check(
    await sb.from('nfl_games')
      .select('id,week,status,stats_final,kickoff_time,home_abbr,away_abbr,home_score,away_score')
      .gte('kickoff_time', iso(now - 5 * 86400e3)).lte('kickoff_time', iso(now + 12 * 3600e3))
      .order('kickoff_time'),
    'read games',
  ).data || []

  const warnings = []
  if (!lastPoll || now - lastPoll > 35 * 60e3) {
    warnings.push(`Nothing has asked ESPN for scores in ${lastPoll ? ago(now - lastPoll).replace(' ago', '') : 'ever'}. The background job (database file 02) does not look like it is running. Open the site during games and it will refresh scores itself, but check that file 02 was run.`)
  }

  const lines = []
  for (const g of games) {
    const all = check(await sb.from('player_game_stats').select('player_id', { count: 'exact', head: true }).eq('game_id', g.id), 'count stats').count ?? 0
    const def = check(await sb.from('player_game_stats').select('player_id', { count: 'exact', head: true }).eq('game_id', g.id).like('player_id', 'DEF-%'), 'count defenses').count ?? 0
    const kick = Date.parse(g.kickoff_time)
    const label = `${g.away_abbr} @ ${g.home_abbr}, week ${g.week}, kicked off ${ago(now - kick)}`
    const state = g.status === 'post' ? `final ${g.away_score}-${g.home_score}` : g.status === 'in' ? 'in progress' : 'not started'
    lines.push(`${label}: ${state}; stats ${g.stats_final ? 'locked as final' : 'not locked yet'}; ${all} player rows, ${def} defense rows`)
    if (g.status === 'pre' && now - kick > 4 * 3600e3) warnings.push(`${g.away_abbr} @ ${g.home_abbr} still shows "not started" ${ago(now - kick).replace(' ago', '')} after kickoff, so the scoreboard has not been refreshed.`)
    if (g.status === 'post' && all === 0) warnings.push(`${g.away_abbr} @ ${g.home_abbr} is final but has no stats saved. Use "Pull stats for a week" below for week ${g.week}.`)
    if (all > 0 && all === def) warnings.push(`${g.away_abbr} @ ${g.home_abbr} has only defense rows and no individual players. Run "Sync players" (step 1), then pull stats for week ${g.week} again.`)
    if (all > 0 && def === 0) warnings.push(`${g.away_abbr} @ ${g.home_abbr} has player stats but no defense (D/ST) rows. Pull stats for week ${g.week} again.`)
    if (g.status === 'post' && !g.stats_final && all > 0) warnings.push(`${g.away_abbr} @ ${g.home_abbr} is final but its stats are not locked yet. They are re-checked for about 20 minutes after the final whistle.`)
  }
  if (games.length === 0) warnings.push('No NFL games found in the last 5 days. Load the schedule first (step 2 below).')

  return {
    lastScoreboardPoll: lastPoll ? ago(now - lastPoll) : 'never',
    lastInjuryRefresh: lastInj ? ago(now - lastInj) : 'never',
    warnings,
    games: lines,
  }
}
