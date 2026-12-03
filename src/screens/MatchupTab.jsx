import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { Badge, Card, Empty, Notice, Select, Spinner, Stack, useLeague } from '../ui'
import { useSeasons } from '../lib/seasons'
import { SLOT_ORDER, expandSlots, fmtPts, isStarter } from '../lib/lineup'

const BRACKET = { championship: 'Championship bracket', consolation: 'Consolation bracket' }

function PlayerCell({ p, align }) {
  if (!p) return <div className="h-12 rounded-lg border border-dashed border-line bg-mist/50" />
  return (
    <div className={`h-12 rounded-lg border border-line px-2 py-1 ${align === 'right' ? 'text-right' : ''}`}>
      <div className="truncate text-sm font-medium text-ink">{p.full_name}</div>
      <div className="flex items-center gap-1.5 text-[11px] text-muted" style={{ justifyContent: align === 'right' ? 'flex-end' : 'flex-start' }}>
        <span>{p.position} · {p.nfl_team ?? 'FA'}</span>
        <span className="font-medium text-ink">{fmtPts(p.points)}</span>
      </div>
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
  const [pick, setPick] = useState(null)
  const [views, setViews] = useState(null)
  const [error, setError] = useState('')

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
      const g = unwrap(await supabase.from('v_matchup_results').select('*')
        .eq('league_id', league.id).eq('season', season).eq('week', week))
      setGames(g)
      setPick((p) => (p && g.some((x) => x.matchup_id === p) ? p
        : (g.find((x) => myTeam && (x.home_team_id === myTeam.id || x.away_team_id === myTeam.id)) ?? g[0])?.matchup_id ?? null))
      setError('')
    } catch (e) { setError(e.message); setGames([]) }
  }, [league.id, season, week, myTeam?.id])

  useEffect(() => { setGames(null); setViews(null); loadGames() }, [loadGames])

  const game = games?.find((g) => g.matchup_id === pick) ?? null

  const loadViews = useCallback(async () => {
    if (!game) { setViews(null); return }
    try {
      const [h, a] = await Promise.all([game.home_team_id, game.away_team_id].map(async (id) =>
        unwrap(await supabase.rpc('lineup_view', { p_team: id, p_season: season, p_week: week }))))
      setViews({ home: h, away: a })
    } catch (e) { setError(e.message) }
  }, [game?.matchup_id, game?.home_team_id, game?.away_team_id, season, week])

  useEffect(() => { loadViews() }, [loadViews])
  useEffect(() => {
    const iv = setInterval(() => { loadGames(); loadViews() }, 30000)
    return () => clearInterval(iv)
  }, [loadGames, loadViews])

  if (games === null || week === null) return <Spinner />
  const nameOf = (id) => teams.find((t) => t.id === id)?.name ?? 'Team'
  const weeks = Array.from({ length: 17 }, (_, i) => i + 1)

  // pair the two lineups slot by slot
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
  const homePts = game ? (game.complete || Number(game.home_points) ? Number(game.home_points) : views ? sum(views.home) : 0) : 0
  const awayPts = game ? (game.complete || Number(game.away_points) ? Number(game.away_points) : views ? sum(views.away) : 0) : 0

  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      <Card
        title="Matchup"
        subtitle="Starters on top, bench below. Points update live while games are on."
        action={
          <div className="flex gap-2">
            <Select aria-label="Season" value={season} onChange={(e) => { setSeason(Number(e.target.value)); setPick(null) }} className="!w-auto">
              {seasons.map((y) => <option key={y} value={y}>{y}</option>)}
            </Select>
            <Select aria-label="Week" value={week} onChange={(e) => { setWeek(Number(e.target.value)); setPick(null) }} className="!w-auto">
              {weeks.map((w) => <option key={w} value={w}>Week {w}{season === league.current_season && w === curWeek ? ' (now)' : ''}</option>)}
            </Select>
          </div>
        }
      >
        {games.length === 0 ? (
          <Empty>No games scheduled for week {week}{week > 14 ? ' yet. Playoff games appear once the commissioner builds the playoffs.' : '.'}</Empty>
        ) : (
          <>
            {games.length > 1 && (
              <Select aria-label="Matchup" value={pick ?? ''} onChange={(e) => setPick(e.target.value)} className="mb-3">
                {games.map((g) => (
                  <option key={g.matchup_id} value={g.matchup_id}>
                    {nameOf(g.home_team_id)} vs {nameOf(g.away_team_id)}{g.bracket ? ` (${BRACKET[g.bracket]})` : ''}
                  </option>
                ))}
              </Select>
            )}
            {game && (
              <>
                <div className="mb-3 flex items-center justify-between gap-3 rounded-xl bg-mist p-3">
                  <div className="min-w-0 flex-1">
                    <div className={`truncate font-display text-lg ${game.home_team_id === myTeam?.id ? 'text-brand-dark' : ''}`}>{nameOf(game.home_team_id)}</div>
                    <div className="font-display text-3xl tabular-nums">{fmtPts(homePts)}</div>
                  </div>
                  <div className="text-center text-xs text-muted">
                    {game.bracket ? <Badge tone="gold">{BRACKET[game.bracket]}</Badge> : 'vs'}
                    <div className="mt-1">{game.complete ? 'Final' : 'In progress'}</div>
                  </div>
                  <div className="min-w-0 flex-1 text-right">
                    <div className={`truncate font-display text-lg ${game.away_team_id === myTeam?.id ? 'text-brand-dark' : ''}`}>{nameOf(game.away_team_id)}</div>
                    <div className="font-display text-3xl tabular-nums">{fmtPts(awayPts)}</div>
                  </div>
                </div>
                {!views ? <Spinner /> : (
                  <>
                    <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">Starters</div>
                    <div className="space-y-1.5">
                      {starters.map((r, i) => (
                        <div key={i} className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                          <PlayerCell p={r.home} />
                          <span className="w-10 text-center font-display text-sm text-brand-dark">{r.slot}</span>
                          <PlayerCell p={r.away} align="right" />
                        </div>
                      ))}
                    </div>
                    {bench.length > 0 && (
                      <>
                        <div className="mb-1 mt-4 text-xs font-medium uppercase tracking-wide text-muted">Bench</div>
                        <div className="space-y-1.5">
                          {bench.map((r, i) => (
                            <div key={i} className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 opacity-80">
                              <PlayerCell p={r.home} />
                              <span className="w-10 text-center text-xs text-muted">{r.home?.slot === 'IR' || r.away?.slot === 'IR' ? 'IR' : 'BN'}</span>
                              <PlayerCell p={r.away} align="right" />
                            </div>
                          ))}
                        </div>
                      </>
                    )}
                  </>
                )}
              </>
            )}
          </>
        )}
      </Card>
    </Stack>
  )
}
