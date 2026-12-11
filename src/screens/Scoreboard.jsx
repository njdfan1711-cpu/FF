import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, ChevronRight } from 'lucide-react'
import { supabase, unwrap } from '../lib/supabase'
import { Avatar, Badge, Button, Card, Empty, Notice, Select, Spinner, Stack, useLeague } from '../ui'
import { useSeasons } from '../lib/seasons'
import PlayerLink from '../components/PlayerLink'
import StatusPills from '../components/StatusPills'
import ScoreBreakdown from '../components/ScoreBreakdown'
import GameLine from '../components/GameLine'
import { useLive } from '../lib/useLive'
import WeekStepper from '../components/WeekStepper'
import { expandSlots, fmtPts, rowShade } from '../lib/lineup'
import { gameText, ptsText } from './MatchupTab'

const BRACKET = { championship: 'Championship', consolation: 'Consolation' }

/** Start 'em once without head-to-head: every entry's score for the week. Tap one for its full lineup. */
export default function Scoreboard() {
  const { league, teams, myTeam } = useLeague()
  const seasons = useSeasons(league.id, league.current_season)
  const [season, setSeason] = useState(league.current_season)
  const [curWeek, setCurWeek] = useState(null)
  const [week, setWeek] = useState(null)
  const [data, setData] = useState(null)
  const [open, setOpen] = useState(() => window.history.state?.entry ?? null)
  const [error, setError] = useState('')

  useEffect(() => {
    supabase.rpc('current_nfl_week', { p_season: league.current_season }).then(({ data }) => {
      const w = Math.min(Number(data) || 1, 17)
      setCurWeek(w)
      setWeek((x) => x ?? w)
    })
  }, [league.current_season])

  const load = useCallback(async () => {
    if (week === null) return
    try {
      const rows = (q) => q.eq('league_id', league.id).eq('season', season)
      const [pts, totals, games, cuts] = await Promise.all([
        rows(supabase.from('v_team_week_points').select('team_id, points')).eq('week', week),
        rows(supabase.from('v_points_standings').select('team_id, points_for')),
        rows(supabase.from('v_matchup_results').select('*')).eq('week', week),
        league.guillotine_enabled ? rows(supabase.from('guillotine_cuts').select('team_id, week')) : { data: [] },
      ])
      setData({
        week,
        points: new Map(unwrap(pts).map((x) => [x.team_id, Number(x.points)])),
        totals: new Map(unwrap(totals).map((x) => [x.team_id, Number(x.points_for)])),
        games: unwrap(games).filter((g) => g.bracket), // only the playoffs have matchups here
        cuts: new Map(unwrap(cuts).map((x) => [x.team_id, x.week])),
      })
      setError('')
    } catch (e) { setError(e.message) }
  }, [league.id, league.guillotine_enabled, season, week])

  useEffect(() => { load() }, [load])
  useEffect(() => { const iv = setInterval(load, 30000); return () => clearInterval(iv) }, [load])

  // an open entry is a history step, so the phone's back button returns to the list
  useEffect(() => {
    const onBack = (e) => setOpen(e.state?.entry ?? null)
    window.addEventListener('popstate', onBack)
    return () => window.removeEventListener('popstate', onBack)
  }, [])
  const show = (id) => {
    window.history.pushState({ ...window.history.state, entry: id }, '')
    setOpen(id)
  }

  if (week === null || (!data && !error)) return <Spinner />

  const ready = data?.week === week
  const pointsOf = (id) => data?.points.get(id) ?? 0
  const teamOf = (id) => teams.find((t) => t.id === id)
  const cutBefore = (id) => (data?.cuts.get(id) ?? 99) < week
  const entries = [...teams].sort((a, b) => cutBefore(a.id) - cutBefore(b.id) || pointsOf(b.id) - pointsOf(a.id) || a.name.localeCompare(b.name))

  const controls = (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <WeekStepper week={week} curWeek={curWeek} showNow={season === league.current_season} onChange={setWeek} />
      {seasons.length > 1 && (
        <Select aria-label="Season" value={season} onChange={(e) => setSeason(Number(e.target.value))} className="!w-auto">
          {seasons.map((y) => <option key={y} value={y}>{y}</option>)}
        </Select>
      )}
    </div>
  )

  if (open && teamOf(open)) {
    return (
      <Stack>
        {error && <Notice tone="error">{error}</Notice>}
        <div><Button small variant="secondary" onClick={() => window.history.back()}><ArrowLeft size={14} className="inline" /> All entries</Button></div>
        <EntryDetail team={teamOf(open)} season={season} week={week} curWeek={curWeek} controls={controls}
          points={pointsOf(open)} total={data?.totals.get(open) ?? 0} mine={open === myTeam?.id} />
      </Stack>
    )
  }

  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      {ready && data.games.length > 0 && (
        <Card title="Playoff matchups">
          <div className="space-y-3">
            {data.games.map((g) => (
              <div key={g.matchup_id} className="overflow-hidden rounded-xl border border-rule">
                {[g.home_team_id, g.away_team_id].map((id) => (
                  <button key={id} type="button" onClick={() => show(id)} className="flex w-full justify-between gap-3 border-b border-rule px-3 py-2 text-left text-sm hover:bg-brand-soft/40">
                    <span className="truncate font-semibold">{teamOf(id)?.name}</span><span className="font-display text-lg tabular-nums">{fmtPts(pointsOf(id))}</span>
                  </button>
                ))}
                <div className="bg-mist px-3 py-1 text-xs text-muted">{BRACKET[g.bracket]}</div>
              </div>
            ))}
          </div>
        </Card>
      )}
      <Card title="Scoreboard" subtitle="Every entry for the week. Tap one to see its picks.">
        {controls}
        {!ready ? <Spinner /> : (
          <ul className="overflow-hidden rounded-lg border border-rule">
            {entries.map((t, i) => (
              <li key={t.id} className="border-b border-rule last:border-b-0">
                <button type="button" onClick={() => show(t.id)} aria-label={`${t.name}: ${fmtPts(pointsOf(t.id))} points, see picks`}
                  className={`flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-brand-soft/40 ${t.id === myTeam?.id ? 'bg-brand-soft/60' : ''} ${cutBefore(t.id) ? 'opacity-60' : ''}`}>
                  <span className="w-5 text-center font-display text-sm text-muted">{cutBefore(t.id) ? '–' : i + 1}</span>
                  <Avatar url={t.owner?.avatar_url} name={t.owner?.display_name ?? ''} size={36} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{t.name}</span>
                    <span className="block truncate text-xs text-muted">{t.owner?.display_name}</span>
                  </span>
                  {data.cuts.has(t.id) && data.cuts.get(t.id) <= week && <Badge tone="out">Cut Wk {data.cuts.get(t.id)}</Badge>}
                  <span className="font-display text-xl tabular-nums">{fmtPts(pointsOf(t.id))}</span>
                  <ChevronRight size={16} className="shrink-0 text-muted" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Stack>
  )
}

function EntryDetail({ team, season, week, curWeek, controls, points, total, mine }) {
  const { league } = useLeague()
  const [rows, setRows] = useState(null)
  const [used, setUsed] = useState([])
  const [breakdown, setBreakdown] = useState(null)
  const live = useLive(season, week)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const [l, u] = await Promise.all([
          supabase.rpc('lineup_view', { p_team: team.id, p_season: season, p_week: week }),
          supabase.from('v_lineup_points').select('week, player_id, full_name, position, points').eq('team_id', team.id).eq('season', season).order('week'),
        ])
        if (!alive) return
        setRows(unwrap(l))
        setUsed(unwrap(u))
        setError('')
      } catch (e) { if (alive) { setError(e.message); setRows((r) => r ?? []) } }
    }
    setRows(null)
    load()
    const iv = setInterval(load, 30000)
    return () => { alive = false; clearInterval(iv) }
  }, [team.id, season, week])

  const bySlot = {}
  ;(rows ?? []).forEach((r) => { (bySlot[r.slot] ??= []).push(r) })
  const seen = {}
  const layout = expandSlots(league.roster_slots).map((slot) => {
    const i = seen[slot] = (seen[slot] ?? -1) + 1
    return { slot, p: bySlot[slot]?.[i] ?? null }
  })
  const empty = !mine && week >= curWeek ? 'Not showing yet' : 'No pick'

  return (
    <>
      <Card title={team.name} subtitle={team.owner?.display_name}>
        {controls}
        {error && <div className="mb-3"><Notice tone="error">{error}</Notice></div>}
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Badge tone="brand">Week {week}: {fmtPts(points)} pts</Badge>
          <Badge tone="neutral">{fmtPts(total)} season</Badge>
        </div>
        {rows === null ? <Spinner /> : (
          <ul className="overflow-hidden rounded-lg border border-rule">
            {layout.map(({ slot, p }, i) => (
              <li key={i} className={`grid grid-cols-[2.75rem_minmax(0,1fr)_auto] items-stretch border-b border-rule last:border-b-0 ${rowShade(p, false, live.has(p?.nfl_team) || p?.game_status === 'in').bg}`}>
                <div className="flex items-center justify-center border-r border-rule bg-brand-soft font-display text-sm text-brand-dark">{slot}</div>
                {p ? (
                  <div className="min-w-0 px-2 py-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <PlayerLink id={p.player_id} name={p.full_name} position={p.position} team={p.nfl_team} className="truncate text-sm font-semibold text-ink" />
                      <StatusPills status={p.injury_status} note={p.injury_note} bye={p.on_bye} className="shrink-0" />
                    </div>
                    <div className="truncate text-xs text-muted">{p.nfl_team ?? 'FA'}–{p.position} · <GameLine player={p} live={live.get(p.nfl_team)} text={gameText(p)} /></div>
                  </div>
                ) : <div className="flex items-center px-2 py-3 text-sm text-muted">{empty}</div>}
                <div className="flex items-center justify-end pr-3">
                  {p && (ptsText(p) === '—' ? <span className="text-muted">—</span> : (
                    <button type="button" onClick={() => setBreakdown(p)} aria-label={`${p.full_name}: ${ptsText(p)} points, see breakdown`}
                      className="font-semibold tabular-nums underline decoration-dotted underline-offset-4">{ptsText(p)}</button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
        {!mine && <p className="mt-2 text-xs text-muted">Other teams’ picks appear at each player’s kickoff.</p>}
      </Card>

      <Card title="Players used this season">
        {used.length === 0 ? <Empty>Nothing to show yet.</Empty> : (
          <ul className="divide-y divide-rule rounded-lg border border-rule">
            {used.map((u) => (
              <li key={`${u.week}-${u.player_id}`} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                <span className="min-w-0 truncate"><span className="mr-2 inline-block w-11 text-xs text-muted">Wk {u.week}</span>{u.full_name} <span className="text-xs text-muted">{u.position}</span></span>
                <span className="tabular-nums">{fmtPts(u.points)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {breakdown && <ScoreBreakdown player={breakdown} week={week} season={season} onClose={() => setBreakdown(null)} />}
    </>
  )
}
