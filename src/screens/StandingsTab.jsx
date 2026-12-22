import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { Avatar, Badge, Button, Card, Empty, Select, Spinner, Stack, useLeague } from '../ui'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { useSeasons } from '../lib/seasons'
import PointsStandings from './PointsStandings'
import { divisionsActive } from '../lib/rules'

const fmt = (v) => Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const record = (r) => `${r.wins}-${r.losses}${r.ties ? `-${r.ties}` : ''}`

export default function StandingsTab() {
  const { league } = useLeague()
  return league.once_enabled && !league.once_head_to_head ? <PointsStandings /> : <RecordStandings />
}

function RecordStandings() {
  const { league, teams, myTeam } = useLeague()
  const [season, setSeason] = useState(league.current_season)
  const seasons = useSeasons(league.id, league.current_season)
  const [budget, setBudget] = useState(new Map())
  const [moves, setMoves] = useState(new Map())
  const [standings, setStandings] = useState(null)
  const [results, setResults] = useState([])
  const [week, setWeek] = useState(null)
  const [divs, setDivs] = useState([])
  const [dsMap, setDsMap] = useState(new Map())
  const [view, setView] = useState('divisions')
  const usesDivisions = divisionsActive(league)
  const [error, setError] = useState('')
  const [sort, setSort] = useState({ key: 'rank', dir: 'asc' }) // tap a column header to sort by it, tap again to flip

  const load = useCallback(async () => {
    try {
      const [s, r, bu, mv, dv, ds] = await Promise.all([
        supabase.from('v_standings').select('*').eq('league_id', league.id).eq('season', season),
        supabase.from('v_matchup_results').select('*').eq('league_id', league.id).eq('season', season).is('bracket', null).order('week'),
        supabase.from('v_team_budget').select('team_id, remaining').eq('league_id', league.id).eq('season', season),
        supabase.from('v_team_moves').select('team_id, moves').eq('league_id', league.id).eq('season', season),
        usesDivisions ? supabase.from('divisions').select('id, name, sort_order').eq('league_id', league.id).order('sort_order').order('name') : Promise.resolve({ data: [] }),
        usesDivisions ? supabase.rpc('division_standings', { p_league: league.id, p_season: season }) : Promise.resolve({ data: [] }),
      ])
      setDivs(dv.data ?? [])
      setDsMap(new Map((ds.data ?? []).map((x) => [x.team_id, x])))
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
  }, [league.id, season, usesDivisions])

  useEffect(() => { setStandings(null); setWeek(null); load() }, [load])

  // Standings only count weeks that are completely finished, so they change about once a week.
  // No live updates and no timers: the page loads when it opens, and again if the person returns to a tab
  // that has been in the background for a while. Live scores belong to the Matchup and Scoreboard screens.
  useEffect(() => {
    let hiddenAt = null
    const onVisible = () => {
      if (document.hidden) { hiddenAt = Date.now(); return }
      if (hiddenAt && Date.now() - hiddenAt > 10 * 60e3) load()
      hiddenAt = null
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [load])

  if (standings === null) return <Spinner />

  const byTeam = new Map(standings.map((s) => [s.team_id, s]))
  const ranked = teams.map((t) => {
    const s = byTeam.get(t.id)
    return {
      id: t.id, name: t.name, owner: t.owner?.display_name, avatar: t.owner?.avatar_url,
      budget: budget.get(t.id) ?? league.waiver_budget ?? 100, moves: moves.get(t.id) ?? 0,
      wins: s?.wins ?? 0, losses: s?.losses ?? 0, ties: s?.ties ?? 0,
      pf: Number(s?.points_for ?? 0), pa: Number(s?.points_against ?? 0),
    }
  }).sort((a, b) => b.wins - a.wins || b.ties - a.ties || a.losses - b.losses || b.pf - a.pf || a.name.localeCompare(b.name))
    .map((r, i) => ({ ...r, rank: i + 1 })) // the real standings rank stays on the row, whatever the sort

  // sorting: the standings order is the tie-breaker, so equal values never jump around
  const pct = (r) => (r.wins + r.losses + r.ties === 0 ? 0 : (r.wins + r.ties / 2) / (r.wins + r.losses + r.ties))
  const SORTS = {
    rank: (r) => r.rank,
    name: (r) => r.name.toLowerCase(),
    record: (r) => pct(r),
    pf: (r) => r.pf,
    pa: (r) => r.pa,
    budget: (r) => r.budget,
    moves: (r) => r.moves,
  }
  // with divisions, each team also carries its overall finish (or playoff seed when division winners are guaranteed) and its finish in its division
  const withRanks = ranked.map((r) => {
    const d = dsMap.get(r.id)
    return usesDivisions && d
      ? { ...r, orank: league.division_winners_playoff ? d.seed : d.overall_rank, drank: d.division_rank, division: d.division_id }
      : { ...r, orank: r.rank, drank: r.rank, division: null }
  })
  const sortRows = (list, field) => list.map((r) => ({ ...r, rank: r[field] })).sort((a, b) => {
    const va = SORTS[sort.key](a), vb = SORTS[sort.key](b)
    const c = typeof va === 'string' ? va.localeCompare(vb) : va - vb
    return (sort.dir === 'asc' ? c : -c) || a.rank - b.rank
  })
  const grouped = usesDivisions && view === 'divisions'
  const groups = grouped
    ? [...divs.map((d) => ({ id: d.id, name: d.name })), { id: null, name: 'No division' }]
        .map((g) => ({ ...g, rows: sortRows(withRanks.filter((r) => (g.id ? r.division === g.id : !divs.some((d) => d.id === r.division))), 'drank') }))
        .filter((g) => g.rows.length > 0)
    : [{ id: 'all', name: null, rows: sortRows(withRanks, 'orank') }]
  // first tap: names and rank A to Z / 1 to 12, numbers biggest first; tapping the same header again flips it
  const tap = (key) => setSort((cur) => (cur.key === key
    ? { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
    : { key, dir: key === 'rank' || key === 'name' ? 'asc' : 'desc' }))
  const Th = ({ k, children, right, last }) => {
    const on = sort.key === k
    return (
      <th aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={`${last ? '' : 'pr-3'} py-0 font-medium ${k === 'rank' ? 'pr-2' : ''}`}>
        <button type="button" onClick={() => tap(k)} title="Tap to sort"
          className={`inline-flex w-full items-center gap-1 py-2 hover:text-ink ${right ? 'justify-end' : ''} ${on ? 'text-brand-dark' : ''}`}>
          {children}
          {on && (sort.dir === 'asc' ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />)}
        </button>
      </th>
    )
  }

  const renderTable = (list, inDivision) => (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-muted">
                <Th k="rank">#</Th>
                <Th k="name">Team</Th>
                <Th k="record">Record</Th>
                <Th k="pf" right><span className="sm:hidden">PF</span><span className="hidden sm:inline">Points for</span></Th>
                <Th k="pa" right><span className="sm:hidden">PA</span><span className="hidden sm:inline">Points against</span></Th>
                {!league.once_enabled && league.waiver_blind_bid && <Th k="budget" right>{league.dynasty_enabled ? 'Cap space' : 'Budget'}</Th>}
                {!league.once_enabled && <Th k="moves" right last>Moves</Th>}
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id} className={`border-b border-line/60 last:border-0 ${r.id === myTeam?.id ? 'bg-brand-soft/60' : ''}`}>
                  <td className="py-2.5 pr-2 font-display text-brand-dark">{r.rank}</td>
                  <td className="py-2.5 pr-3">
                    <div className="flex items-center gap-2">
                      <span className="hidden sm:block"><Avatar url={r.avatar} name={r.owner ?? ''} size={28} /></span>
                      <div>
                        <div className="font-medium">{r.name}{inDivision && r.rank === 1 && r.wins + r.losses + r.ties > 0 && <span className="ml-2 align-middle"><Badge tone="gold">Leader</Badge></span>}</div>
                        <div className="text-xs text-muted">{r.owner}</div>
                      </div>
                    </div>
                  </td>
                  <td className="py-2.5 pr-3 font-medium">{record(r)}</td>
                  <td className="py-2.5 pr-3 text-right tabular-nums">{fmt(r.pf)}</td>
                  <td className="py-2.5 pr-3 text-right tabular-nums">{fmt(r.pa)}</td>
                  {!league.once_enabled && league.waiver_blind_bid && <td className="py-2.5 pr-3 text-right tabular-nums">{r.budget}</td>}
                  {!league.once_enabled && <td className="py-2.5 text-right tabular-nums">{r.moves}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
  )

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
        {usesDivisions && (
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Button small variant={view === 'divisions' ? 'primary' : 'ghost'} onClick={() => setView('divisions')}>By division</Button>
            <Button small variant={view === 'overall' ? 'primary' : 'ghost'} onClick={() => setView('overall')}>Overall</Button>
            {view === 'overall' && league.division_winners_playoff && <span className="text-xs text-muted">Playoff order: division winners first.</span>}
          </div>
        )}
        {groups.map((g) => (
          <div key={g.id} className="mb-4 last:mb-0">
            {g.name && <div className="mb-1 font-display text-sm text-brand-dark">{g.name}</div>}
            {renderTable(g.rows, grouped)}
          </div>
        ))}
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
