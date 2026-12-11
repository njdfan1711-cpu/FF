import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { Card, Notice, Select, Spinner, Stack, useLeague } from '../ui'
import { useSeasons } from '../lib/seasons'
import { fmtPts } from '../lib/lineup'

/** Start 'em once without a schedule: standings are total points. */
export default function PointsStandings() {
  const { league, teams, myTeam } = useLeague()
  const seasons = useSeasons(league.id, league.current_season)
  const [season, setSeason] = useState(league.current_season)
  const [totals, setTotals] = useState(null)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      setTotals(unwrap(await supabase.from('v_points_standings').select('team_id, points_for, best_week').eq('league_id', league.id).eq('season', season)))
      setError('')
    } catch (e) { setError(e.message); setTotals((p) => p ?? []) }
  }, [league.id, season])

  useEffect(() => { load() }, [load])
  useEffect(() => { const iv = setInterval(load, 30000); return () => clearInterval(iv) }, [load])

  if (totals === null) return <Spinner />

  const total = new Map(totals.map((x) => [x.team_id, x]))
  const ranked = teams.map((t) => ({ t, pf: Number(total.get(t.id)?.points_for ?? 0), best: Number(total.get(t.id)?.best_week ?? 0) }))
    .sort((a, b) => b.pf - a.pf || b.best - a.best || a.t.name.localeCompare(b.t.name))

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
    </Stack>
  )
}
