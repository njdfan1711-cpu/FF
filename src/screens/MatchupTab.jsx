import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { Avatar, Badge, Card, Empty, Notice, Select, Spinner, Stack, useLeague } from '../ui'
import { useSeasons } from '../lib/seasons'
import PlayerLink from '../components/PlayerLink'
import StatusPills from '../components/StatusPills'
import ScoreBreakdown from '../components/ScoreBreakdown'
import WeekStepper from '../components/WeekStepper'
import { SLOT_ORDER, expandSlots, fmtPts, isStarter, kickoffCompact, rowShade, shortName } from '../lib/lineup'

const BRACKET = { championship: 'Championship bracket', consolation: 'Consolation bracket' }

const recordText = (s) => (s ? `${s.wins}-${s.losses}${s.ties ? `-${s.ties}` : ''}` : '0-0')

const gameText = (p) => {
  if (p.on_bye) return 'Bye week'
  if (!p.opp) return 'No game'
  const opp = p.opp.replace('@ ', '@') // "@NYG": saves a few pixels per line on a phone
  if (p.game_status === 'post') return `Final ${opp}`
  if (p.game_status === 'in') return `Live ${opp}`
  return `${p.kickoff_time ? `${kickoffCompact(p.kickoff_time)} ` : ''}${opp}`
}
const ptsText = (p) => (p.game_status === 'in' || p.game_status === 'post' || Number(p.points) !== 0 ? fmtPts(p.points) : '—')

// red = bye, yellow = injury designation, none = IR, gray = bench (see rowShade)
const EDGES = { left: { out: 'border-l-4 border-l-out', gold: 'border-l-4 border-l-gold' }, right: { out: 'border-r-4 border-r-out', gold: 'border-r-4 border-r-gold' } }

/** One side of a Yahoo-style row: player on the outside, points next to the slot column. Every line is clipped so nothing can push the columns out of line. */
function Side({ p, right, bench, onPoints, emptyText = 'Empty' }) {
  if (!p) return <div className={`flex min-w-0 items-center px-2 py-2 text-xs text-muted/70 ${bench ? 'bg-slate-200/60' : ''} ${right ? 'justify-end' : ''}`}>{emptyText}</div>
  const info = (
    <div className={`min-w-0 flex-1 ${right ? 'text-right' : ''}`}>
      <div className={`flex min-w-0 items-center gap-1 ${right ? 'justify-end' : ''}`}>
        <span className="min-w-0 text-[13px] font-semibold text-ink sm:text-sm">
          <PlayerLink id={p.player_id} name={p.full_name} position={p.position} team={p.nfl_team}
            className={`block max-w-full truncate ${right ? '!text-right' : ''}`}>{shortName(p.full_name, p.position, p.nfl_team)}</PlayerLink>
        </span>
      </div>
      <div className={`flex min-w-0 items-center gap-1 text-[11px] text-muted sm:text-xs ${right ? 'justify-end' : ''}`}>
        <span className="shrink-0">{p.nfl_team ?? 'FA'}–{p.position}</span>
        <StatusPills status={p.injury_status} note={p.injury_note} bye={p.on_bye} className="shrink-0 !px-1.5" />
      </div>
      <div className="truncate text-[11px] text-muted sm:text-xs">{gameText(p)}</div>
    </div>
  )
  const shown = ptsText(p)
  const ptsCls = `w-9 shrink-0 text-[13px] font-semibold tabular-nums text-ink sm:w-14 sm:text-sm ${right ? 'text-left' : 'text-right'}`
  // tap the points for the scoring log
  const pts = shown === '—'
    ? <span className={ptsCls}>{shown}</span>
    : <button type="button" onClick={() => onPoints(p)} title="See the scoring breakdown" aria-label={`${p.full_name}: ${shown} points, see breakdown`}
        className={`${ptsCls} underline decoration-dotted decoration-muted/60 underline-offset-4 hover:text-brand-dark`}>{shown}</button>
  const shade = rowShade(p, bench)
  return (
    <div className={`flex min-w-0 items-center gap-1 px-1.5 py-1.5 sm:gap-2 sm:px-3 sm:py-2 ${shade.bg} ${shade.edge ? EDGES[right ? 'right' : 'left'][shade.edge] : ''}`}>
      {right ? <>{pts}{info}</> : <>{info}{pts}</>}
    </div>
  )
}

function Row({ slot, home, away, bench, onPoints, emptyText }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_2.25rem_minmax(0,1fr)] border-b border-rule last:border-b-0 sm:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]">
      <Side p={home} emptyText={emptyText} bench={bench} onPoints={onPoints} />
      <div className={`flex items-center justify-center border-x border-rule font-display text-sm ${bench ? 'bg-slate-200 text-slate-600' : 'bg-brand-soft text-brand-dark'}`}>{slot}</div>
      <Side p={away} emptyText={emptyText} right bench={bench} onPoints={onPoints} />
    </div>
  )
}

export default function MatchupTab() {
  const { league, teams, myTeam } = useLeague()
  const seasons = useSeasons(league.id, league.current_season)
  const [season, setSeason] = useState(league.current_season)
  const [curWeek, setCurWeek] = useState(null)
  const [week, setWeek] = useState(null)
  const [games, setGames] = useState(null)
  const [standings, setStandings] = useState([])
  const [pick, setPick] = useState(null)
  const [view, setView] = useState('detail') // 'detail' = one matchup, 'all' = every matchup this week
  const [views, setViews] = useState(null)
  const [error, setError] = useState('')
  const [breakdown, setBreakdown] = useState(null) // the player whose scoring log is open
  const pointsOnly = !!league.once_enabled && !league.once_head_to_head
  const [totals, setTotals] = useState([])
  useEffect(() => {
    if (!pointsOnly) return
    supabase.from('v_points_standings').select('team_id, points_for').eq('league_id', league.id).eq('season', season)
      .then(({ data }) => setTotals(data ?? []))
  }, [pointsOnly, league.id, season])

  useEffect(() => {
    supabase.rpc('current_nfl_week', { p_season: league.current_season }).then(({ data }) => {
      const w = Number(data) || 1
      setCurWeek(w)
      setWeek((x) => x ?? Math.min(w, 17))
    })
  }, [league.current_season])

  const loadGames = useCallback(async () => {
    if (week === null) return
    try {
      const [g, st] = await Promise.all([
        supabase.from('v_matchup_results').select('*').eq('league_id', league.id).eq('season', season).eq('week', week),
        supabase.from('v_standings').select('*').eq('league_id', league.id).eq('season', season),
      ])
      const list = unwrap(g).filter((m) => !pointsOnly || m.bracket) // points leagues only play head-to-head in the playoffs
      setStandings(st.data ?? [])
      setGames(list)
      setPick((p) => (p && list.some((x) => x.matchup_id === p) ? p
        : (list.find((x) => myTeam && (x.home_team_id === myTeam.id || x.away_team_id === myTeam.id)) ?? list[0])?.matchup_id ?? null))
      setError('')
    } catch (e) { setError(e.message); setGames([]) }
  }, [league.id, season, week, myTeam?.id, pointsOnly])

  useEffect(() => { setGames(null); setViews(null); loadGames() }, [loadGames])

  const game = games?.find((g) => g.matchup_id === pick) ?? null

  const loadViews = useCallback(async () => {
    if (!game || view !== 'detail') { setViews(null); return }
    try {
      const [h, a] = await Promise.all([game.home_team_id, game.away_team_id].map(async (id) =>
        unwrap(await supabase.rpc('lineup_view', { p_team: id, p_season: season, p_week: week }))))
      setViews({ home: h, away: a })
    } catch (e) { setError(e.message) }
  }, [game?.matchup_id, game?.home_team_id, game?.away_team_id, season, week, view])

  useEffect(() => { loadViews() }, [loadViews])
  useEffect(() => {
    const iv = setInterval(() => { loadGames(); loadViews() }, 30000)
    return () => clearInterval(iv)
  }, [loadGames, loadViews])

  // rank + record for every team, same order as the Standings tab
  const info = useMemo(() => {
    if (pointsOnly) {
      const pf = new Map(totals.map((s) => [s.team_id, Number(s.points_for)]))
      return new Map([...teams].sort((a, b) => (pf.get(b.id) ?? 0) - (pf.get(a.id) ?? 0) || a.name.localeCompare(b.name))
        .map((t, i) => [t.id, { rank: i + 1, record: `${fmtPts(pf.get(t.id) ?? 0)} season` }]))
    }
    const by = new Map(standings.map((s) => [s.team_id, s]))
    const ranked = teams.map((t) => {
      const s = by.get(t.id)
      return { t, s, w: s?.wins ?? 0, l: s?.losses ?? 0, ti: s?.ties ?? 0, pf: Number(s?.points_for ?? 0) }
    }).sort((a, b) => b.w - a.w || b.ti - a.ti || a.l - b.l || b.pf - a.pf || a.t.name.localeCompare(b.t.name))
    return new Map(ranked.map((x, i) => [x.t.id, { rank: i + 1, record: recordText(x.s) }]))
  }, [teams, standings, totals, pointsOnly])

  if (games === null || week === null) return <Spinner />
  const teamOf = (id) => teams.find((t) => t.id === id)
  const nameOf = (id) => teamOf(id)?.name ?? 'Team'

  const rowsFor = () => {
    if (!views) return { starters: [], bench: [] }
    const take = (list) => {
      const bySlot = {}
      list.filter((r) => isStarter(r.slot)).forEach((r) => { (bySlot[r.slot] ??= []).push(r) })
      return bySlot
    }
    const h = take(views.home), a = take(views.away)
    const layout = expandSlots(league.roster_slots)
    const used = {}
    const starters = layout.map((slot) => {
      const i = used[slot] = (used[slot] ?? -1) + 1
      return { slot, home: h[slot]?.[i] ?? null, away: a[slot]?.[i] ?? null }
    })
    const rest = (list) => list.filter((r) => !isStarter(r.slot))
      .sort((x, y) => SLOT_ORDER.indexOf(x.slot) - SLOT_ORDER.indexOf(y.slot) || x.full_name.localeCompare(y.full_name))
    const hb = rest(views.home), ab = rest(views.away)
    const bench = Array.from({ length: Math.max(hb.length, ab.length) }, (_, i) => ({ home: hb[i] ?? null, away: ab[i] ?? null }))
    return { starters, bench }
  }
  const { starters, bench } = rowsFor()
  const sum = (list) => list.filter((r) => isStarter(r.slot)).reduce((s, r) => s + Number(r.points), 0)
  const scoreOf = (g, side, list) => {
    const stored = Number(side === 'home' ? g.home_points : g.away_points)
    return g.complete || stored ? stored : list ? sum(list) : 0
  }
  const homePts = game ? scoreOf(game, 'home', views?.home) : 0
  const awayPts = game ? scoreOf(game, 'away', views?.away) : 0

  const seg = (id, label) => (
    <button type="button" aria-pressed={view === id} onClick={() => setView(id)}
      className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${view === id ? 'bg-brand text-white' : 'text-ink hover:bg-brand-soft'}`}>{label}</button>
  )

  const statusBadge = (g) => {
    const live = !g.complete && (Number(g.home_points) !== 0 || Number(g.away_points) !== 0)
    return g.complete ? <Badge tone="neutral">Final</Badge> : live ? <Badge tone="alive">In progress</Badge> : <Badge tone="gold">Upcoming</Badge>
  }

  const teamLine = (id, pts, won) => {
    const t = teamOf(id), i = info.get(id)
    return (
      <div className="flex items-center gap-3 px-3 py-2.5">
        <span className="w-6 text-center font-display text-sm text-muted">{i?.rank}</span>
        <Avatar url={t?.owner?.avatar_url} name={t?.owner?.display_name ?? ''} size={40} />
        <div className="min-w-0 flex-1">
          <div className={`truncate text-sm font-semibold ${id === myTeam?.id ? 'text-brand-dark' : 'text-ink'}`}>{t?.name ?? 'Team'}</div>
          <div className="text-xs text-muted">{i?.record}</div>
        </div>
        <span className={`font-display text-xl tabular-nums ${won ? 'text-ink' : 'text-muted'}`}>{fmtPts(pts)}</span>
      </div>
    )
  }

  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      <Card
        title={view === 'all' ? 'All matchups' : 'Matchup'}
        subtitle={view === 'all' ? 'Tap a matchup to open it. Scores update live while games are on.' : 'Starters on top, bench below. Points update live while games are on.'}
      >
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <WeekStepper week={week} curWeek={curWeek} showNow={season === league.current_season}
            onChange={(w) => { setWeek(w); setPick(null) }} />
          <div role="group" aria-label="View" className="inline-flex rounded-full border border-line bg-paper p-0.5">
            {seg('detail', 'Matchup')}
            {seg('all', 'All matchups')}
          </div>
          {seasons.length > 1 && (
            <Select aria-label="Season" value={season} onChange={(e) => { setSeason(Number(e.target.value)); setPick(null) }} className="!w-auto">
              {seasons.map((y) => <option key={y} value={y}>{y}</option>)}
            </Select>
          )}
        </div>

        {games.length === 0 ? (
          <Empty>No games scheduled for week {week}{week > 14 ? ' yet. Playoff games appear once the commissioner builds the playoffs.' : pointsOnly ? '. This league plays for total points; see the Standings tab.' : '.'}</Empty>
        ) : view === 'all' ? (
          <ul className="space-y-3">
            {games.map((g) => {
              const hp = Number(g.home_points), ap = Number(g.away_points)
              return (
                <li key={g.matchup_id}>
                  <button type="button" onClick={() => { setPick(g.matchup_id); setView('detail') }}
                    aria-label={`Open ${nameOf(g.home_team_id)} vs ${nameOf(g.away_team_id)}`}
                    className="block w-full overflow-hidden rounded-xl border border-rule bg-paper text-left transition-colors hover:bg-brand-soft/40">
                    {teamLine(g.home_team_id, hp, g.complete && hp >= ap)}
                    <div className="border-t border-rule" />
                    {teamLine(g.away_team_id, ap, g.complete && ap >= hp)}
                    <div className="flex items-center justify-between border-t border-line bg-mist px-3 py-1.5 text-xs text-muted">
                      <span>{g.bracket ? BRACKET[g.bracket] : `Week ${g.week}`}</span>
                      {statusBadge(g)}
                    </div>
                  </button>
                </li>
              )
            })}
          </ul>
        ) : game && (
          <>
            <div className="mb-3 flex items-center justify-between gap-3 rounded-xl bg-mist p-3">
              {[['home', game.home_team_id, homePts], ['away', game.away_team_id, awayPts]].map(([side, id, pts]) => {
                const t = teamOf(id), i = info.get(id), right = side === 'away'
                const avatar = (
                  <>
                    <span className="shrink-0 sm:hidden"><Avatar url={t?.owner?.avatar_url} name={t?.owner?.display_name ?? ''} size={32} /></span>
                    <span className="hidden shrink-0 sm:block"><Avatar url={t?.owner?.avatar_url} name={t?.owner?.display_name ?? ''} size={44} /></span>
                  </>
                )
                return (
                  <div key={side} className={`flex min-w-0 flex-1 items-center gap-3 ${right ? 'flex-row-reverse text-right' : ''}`}>
                    {avatar}
                    <div className="min-w-0">
                      <div className={`truncate font-display text-[15px] leading-tight sm:text-lg ${id === myTeam?.id ? 'text-brand-dark' : ''}`}>{t?.name ?? 'Team'}</div>
                      <div className="text-xs text-muted">{i?.record} · #{i?.rank}</div>
                      <div className="font-display text-3xl tabular-nums">{fmtPts(pts)}</div>
                    </div>
                  </div>
                )
              })}
            </div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
              <span>{game.bracket ? <Badge tone="gold">{BRACKET[game.bracket]}</Badge> : `Week ${game.week}`}</span>
              {statusBadge(game)}
            </div>
            {!views ? <Spinner /> : (
              <div className="overflow-hidden rounded-lg border border-rule">
                <div className="grid grid-cols-[minmax(0,1fr)_2.25rem_minmax(0,1fr)] border-b border-rule bg-brand-soft text-xs font-semibold text-brand-dark sm:grid-cols-[minmax(0,1fr)_3rem_minmax(0,1fr)]">
                  <div className="truncate px-3 py-1.5">{nameOf(game.home_team_id)}</div>
                  <div />
                  <div className="truncate px-3 py-1.5 text-right">{nameOf(game.away_team_id)}</div>
                </div>
                {starters.map((r, i) => <Row key={i} slot={r.slot} home={r.home} away={r.away} emptyText={league.once_enabled ? 'Hidden / empty' : 'Empty'} onPoints={setBreakdown} />)}
                {bench.length > 0 && (
                  <>
                    <div className="border-y border-rule bg-slate-200 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600">Bench</div>
                    {bench.map((r, i) => (
                      <Row key={i} slot={r.home?.slot === 'IR' || r.away?.slot === 'IR' ? 'IR' : 'BN'} home={r.home} away={r.away} bench onPoints={setBreakdown} />
                    ))}
                  </>
                )}
              </div>
            )}
          </>
        )}
      </Card>
      {breakdown && <ScoreBreakdown player={breakdown} week={week} season={season} onClose={() => setBreakdown(null)} />}
    </Stack>
  )
}
