import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { Avatar, Badge, Button, Card, Empty, Select, Spinner, Stack, useLeague } from '../ui'
import { useSeasons } from '../lib/seasons'

const fmt = (v) => Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const record = (r) => `${r.wins}-${r.losses}${r.ties ? `-${r.ties}` : ''}`

export default function StandingsTab() {
  const { league, teams, myTeam } = useLeague()
  const [season, setSeason] = useState(league.current_season)
  const seasons = useSeasons(league.id, league.current_season)
  const [budget, setBudget] = useState(new Map())
  const [moves, setMoves] = useState(new Map())
  const [standings, setStandings] = useState(null)
  const [results, setResults] = useState([])
  const [week, setWeek] = useState(null)
  const [error, setError] = useState('')
  const timer = useRef(null)

  const load = useCallback(async () => {
    try {
      const [s, r, bu, mv] = await Promise.all([
        supabase.from('v_standings').select('*').eq('league_id', league.id).eq('season', season),
        supabase.from('v_matchup_results').select('*').eq('league_id', league.id).eq('season', season).is('bracket', null).order('week'),
        supabase.from('v_team_budget').select('team_id, remaining').eq('league_id', league.id).eq('season', season),
        supabase.from('v_team_moves').select('team_id, moves').eq('league_id', league.id).eq('season', season),
      ])
      setBudget(new Map((bu.data ?? []).map((x) => [x.team_id, x.remaining])))
      setMoves(new Map((mv.data ?? []).map((x) => [x.team_id, x.moves])))
      setStandings(unwrap(s))
      const rows = unwrap(r)
      setResults(rows)
      setWeek((w) => {
        if (w !== null) return w
        const open = rows.filter((m) => !m.complete).map((m) => m.week)
        if (open.length) return Math.min(...open)
        return rows.length ? Math.max(...rows.map((m) => m.week)) : 1
      })
      setError('')
    } catch (e) {
      setError(e.message)
      setStandings((p) => p ?? [])
    }
  }, [league.id, season])

  useEffect(() => { setStandings(null); setWeek(null); load() }, [load])

  // live scores: refresh when stats change (debounced) and every 30 seconds as a backstop
  useEffect(() => {
    const ping = () => { clearTimeout(timer.current); timer.current = setTimeout(load, 2000) }
    const ch = supabase.channel(`standings-${league.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'player_game_stats' }, ping)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'nfl_games' }, ping)
      .subscribe()
    const iv = setInterval(load, 30000)
    return () => { clearTimeout(timer.current); clearInterval(iv); supabase.removeChannel(ch) }
  }, [league.id, load])

  if (standings === null) return <Spinner />

  const byTeam = new Map(standings.map((s) => [s.team_id, s]))
  const rows = teams.map((t) => {
    const s = byTeam.get(t.id)
    return {
      id: t.id, name: t.name, owner: t.owner?.display_name, avatar: t.owner?.avatar_url,
      budget: budget.get(t.id) ?? league.waiver_budget ?? 100, moves: moves.get(t.id) ?? 0,
      wins: s?.wins ?? 0, losses: s?.losses ?? 0, ties: s?.ties ?? 0,
      pf: Number(s?.points_for ?? 0), pa: Number(s?.points_against ?? 0),
    }
  }).sort((a, b) => b.wins - a.wins || b.ties - a.ties || a.losses - b.losses || b.pf - a.pf || a.name.localeCompare(b.name))

  const weeks = [...new Set(results.map((m) => m.week))].sort((a, b) => a - b)
  const thisWeek = results.filter((m) => m.week === week)
  const nameOf = (id) => teams.find((t) => t.id === id)?.name ?? 'Team'

  return (
    <Stack>
      <Card
        title="Standings"
        subtitle={season === league.current_season ? 'Only finished NFL weeks count. Regular season only; playoffs are on the Playoffs tab.' : `Final regular-season standings for ${season}. Teams are shown with their current names.`}
        action={
          <Select aria-label="Season" value={season} onChange={(e) => setSeason(Number(e.target.value))} className="!w-auto">
            {seasons.map((y) => <option key={y} value={y}>{y}{y === league.current_season ? ' (current)' : ''}</option>)}
          </Select>
        }
      >
        {error && <p className="mb-2 text-sm text-out">{error}</p>}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-muted">
                <th className="py-2 pr-2 font-medium">#</th>
                <th className="py-2 pr-3 font-medium">Team</th>
                <th className="py-2 pr-3 font-medium">Record</th>
                <th className="py-2 pr-3 text-right font-medium">Points for</th>
                <th className="py-2 pr-3 text-right font-medium">Points against</th>
                {league.waiver_blind_bid && <th className="py-2 pr-3 text-right font-medium">Budget</th>}
                <th className="py-2 text-right font-medium">Moves</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id} className={`border-b border-line/60 last:border-0 ${r.id === myTeam?.id ? 'bg-brand-soft/60' : ''}`}>
                  <td className="py-2.5 pr-2 font-display text-brand-dark">{i + 1}</td>
                  <td className="py-2.5 pr-3">
                    <div className="flex items-center gap-2">
                      <Avatar url={r.avatar} name={r.owner ?? ''} size={28} />
                      <div>
                        <div className="font-medium">{r.name}</div>
                        <div className="text-xs text-muted">{r.owner}</div>
                      </div>
                    </div>
                  </td>
                  <td className="py-2.5 pr-3 font-medium">{record(r)}</td>
                  <td className="py-2.5 pr-3 text-right tabular-nums">{fmt(r.pf)}</td>
                  <td className="py-2.5 pr-3 text-right tabular-nums">{fmt(r.pa)}</td>
                  {league.waiver_blind_bid && <td className="py-2.5 pr-3 text-right tabular-nums">{r.budget}</td>}
                  <td className="py-2.5 text-right tabular-nums">{r.moves}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Schedule and scores" subtitle={`${season} season. Pick a week to see every matchup. Scores update live while games are on.`}
        action={weeks.length > 0 && (
          <Select aria-label="Week" value={week ?? ''} onChange={(e) => setWeek(Number(e.target.value))} className="!w-auto">
            {weeks.map((w) => <option key={w} value={w}>Week {w}</option>)}
          </Select>
        )}
      >
        {weeks.length === 0 ? (
          <Empty>{season === league.current_season ? 'No schedule yet. Your commissioner builds it in Commissioner tools, Schedule.' : `No games were saved for ${season}.`}</Empty>
        ) : (
          <ul className="space-y-2">
            {thisWeek.map((m) => {
              const hw = Number(m.home_points), aw = Number(m.away_points)
              const live = !m.complete && (hw !== 0 || aw !== 0)
              return (
                <li key={m.matchup_id} className="rounded-lg border border-line p-3">
                  <div className="mb-2 flex justify-end">
                    {m.complete ? <Badge tone="neutral">Final</Badge> : live ? <Badge tone="alive">In progress</Badge> : <Badge tone="gold">Upcoming</Badge>}
                  </div>
                  {[[m.home_team_id, hw, aw], [m.away_team_id, aw, hw]].map(([id, mine, theirs], i) => (
                    <div key={i} className="flex items-center justify-between py-0.5">
                      <span className={`truncate ${m.complete && mine > theirs ? 'font-semibold' : ''} ${id === myTeam?.id ? 'text-brand-dark' : ''}`}>{nameOf(id)}</span>
                      <span className={`font-display text-lg tabular-nums ${m.complete && mine > theirs ? 'text-ink' : 'text-muted'}`}>{fmt(mine)}</span>
                    </div>
                  ))}
                </li>
              )
            })}
          </ul>
        )}
        <div className="mt-3"><Button variant="ghost" small onClick={load}>Refresh now</Button></div>
      </Card>
    </Stack>
  )
}
