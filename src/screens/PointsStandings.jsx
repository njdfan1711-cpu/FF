import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { Card, Notice, Select, Spinner, Stack, useLeague } from '../ui'
import WeekStepper from '../components/WeekStepper'
import TeamWeekPicks from '../components/TeamWeekPicks'
import { useSeasons } from '../lib/seasons'
import { fmtPts } from '../lib/lineup'

/** Start 'em once without a schedule: standings are total points. */
export default function PointsStandings() {
  const { league, teams, myTeam } = useLeague()
  const seasons = useSeasons(league.id, league.current_season)
  const [season, setSeason] = useState(league.current_season)
  const [curWeek, setCurWeek] = useState(null)
  const [week, setWeek] = useState(null)
  const [totals, setTotals] = useState(null)
  const [weekPts, setWeekPts] = useState([])
  const [open, setOpen] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    supabase.rpc('current_nfl_week', { p_season: league.current_season }).then(({ data }) => {
      const w = Math.min(Number(data) || 1, 17)
      setCurWeek(w)
      setWeek(w)
    })
  }, [league.current_season])

  const load = useCallback(async () => {
    if (week === null) return
    try {
      const [t, w] = await Promise.all([
        supabase.from('v_points_standings').select('team_id, points_for, best_week').eq('league_id', league.id).eq('season', season),
        supabase.from('v_team_week_points').select('team_id, points').eq('league_id', league.id).eq('season', season).eq('week', week),
      ])
      setTotals(unwrap(t))
      setWeekPts(unwrap(w))
      setError('')
    } catch (e) { setError(e.message); setTotals((p) => p ?? []) }
  }, [league.id, season, week])

  useEffect(() => { load() }, [load])
  useEffect(() => { const iv = setInterval(load, 30000); return () => clearInterval(iv) }, [load])

  if (totals === null || week === null) return <Spinner />

  const total = new Map(totals.map((x) => [x.team_id, x]))
  const wk = new Map(weekPts.map((x) => [x.team_id, Number(x.points)]))
  const ranked = teams.map((t) => ({ t, pf: Number(total.get(t.id)?.points_for ?? 0), best: Number(total.get(t.id)?.best_week ?? 0) }))
    .sort((a, b) => b.pf - a.pf || b.best - a.best || a.t.name.localeCompare(b.t.name))
  const weekly = [...teams].sort((a, b) => (wk.get(b.id) ?? 0) - (wk.get(a.id) ?? 0) || a.name.localeCompare(b.name))

  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      <Card title="Standings" subtitle={`Total points, Weeks 1–${league.regular_season_weeks}. Playoffs are on the Playoffs tab.`}
        action={seasons.length > 1 && (
          <Select aria-label="Season" value={season} onChange={(e) => setSeason(Number(e.target.value))} className="!w-auto">
            {seasons.map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>
        )}>
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-line text-muted">
              <th className="py-2 pr-2 font-medium">#</th><th className="py-2 pr-3 font-medium">Team</th>
              <th className="py-2 pr-3 text-right font-medium">Best wk</th><th className="py-2 text-right font-medium">Points</th>
            </tr>
          </thead>
          <tbody>
            {ranked.map((r, i) => (
              <tr key={r.t.id} className={`border-b border-line/60 last:border-0 ${r.t.id === myTeam?.id ? 'bg-brand-soft/60' : ''}`}>
                <td className="py-2.5 pr-2 font-display text-brand-dark">{i + 1}</td>
                <td className="py-2.5 pr-3"><div className="font-medium">{r.t.name}</div><div className="text-xs text-muted">{r.t.owner?.display_name}</div></td>
                <td className="py-2.5 pr-3 text-right tabular-nums text-muted">{fmtPts(r.best)}</td>
                <td className="py-2.5 text-right font-semibold tabular-nums">{fmtPts(r.pf)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card title="Week by week" subtitle="Tap a team to see its picks.">
        <div className="mb-3"><WeekStepper week={week} curWeek={curWeek} showNow={season === league.current_season} onChange={(w) => { setWeek(w); setOpen(null) }} /></div>
        <ul className="overflow-hidden rounded-lg border border-rule">
          {weekly.map((t) => (
            <li key={t.id} className="border-b border-rule last:border-b-0">
              <button type="button" aria-expanded={open === t.id} onClick={() => setOpen(open === t.id ? null : t.id)}
                className={`flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-brand-soft/40 ${t.id === myTeam?.id ? 'bg-brand-soft/60' : ''}`}>
                <span className="truncate text-sm font-semibold">{t.name}</span>
                <span className="font-display text-lg tabular-nums">{fmtPts(wk.get(t.id) ?? 0)}</span>
              </button>
              {open === t.id && <TeamWeekPicks teamId={t.id} season={season} week={week} />}
            </li>
          ))}
        </ul>
      </Card>
    </Stack>
  )
}
