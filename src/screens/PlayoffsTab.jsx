import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Notice, Select, Spinner, Stack, useAction, useLeague } from '../ui'
import { useSeasons } from '../lib/seasons'

const fmt = (v) => Number(v).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2 })
const ROUND_NAMES = { 1: 'Round 1', 2: 'Semifinals', 3: 'Final' }

export default function PlayoffsTab() {
  const { league, teams, myTeam, isCommissioner } = useLeague()
  const seasons = useSeasons(league.id, league.current_season)
  const [season, setSeason] = useState(league.current_season)
  const [games, setGames] = useState(null)
  const [seeds, setSeeds] = useState([])
  const [order, setOrder] = useState(null) // draft-order preview, null until both finals are final
  const [error, setError] = useState('')
  const act = useAction()
  const once = !!league.once_enabled
  const seedBy = once && !league.once_head_to_head ? 'total points' : 'record'

  const load = useCallback(async () => {
    try {
      const [g, s] = await Promise.all([
        supabase.from('v_matchup_results').select('*').eq('league_id', league.id).eq('season', season).not('bracket', 'is', null).order('round'),
        supabase.from('playoff_seeds').select('bracket, seed, team_id, reg_rank').eq('league_id', league.id).eq('season', season),
      ])
      setGames(unwrap(g))
      setSeeds(unwrap(s))
      setError('')
    } catch (e) {
      setError(e.message)
      setGames((p) => p ?? [])
    }
    const o = await supabase.rpc('playoff_draft_order', { p_league: league.id, p_season: season })
    setOrder(o.error ? null : o.data)
  }, [league.id, season])

  useEffect(() => { setGames(null); load() }, [load])
  useEffect(() => {
    const iv = setInterval(load, 30000)
    return () => clearInterval(iv)
  }, [load])

  if (games === null) return <Spinner />

  const nameOf = (id) => teams.find((t) => t.id === id)?.name ?? 'Team'
  const seedOf = (id) => seeds.find((s) => s.team_id === id)
  const built = seeds.length > 0

  const build = (force) => {
    if (built && !window.confirm('Rebuild the playoffs? Every playoff game for this season is replaced.')) return
    act.run(async () => {
      unwrap(await supabase.rpc('build_playoffs', { p_league: league.id, p_season: season, p_force: force }))
      await load()
    }, 'Playoffs built')
  }
  const advance = () => act.run(async () => {
    const n = unwrap(await supabase.rpc('advance_playoffs', { p_league: league.id, p_season: season }))
    await load()
    if (!n) throw new Error('Nothing to advance yet. Every game in the current round has to be final.')
  }, 'Next round created')
  const applyOrder = () => {
    if (!window.confirm(`Set the ${season + 1} draft order from the playoff results? This replaces any order already set for ${season + 1}.`)) return
    act.run(async () => {
      unwrap(await supabase.rpc('set_draft_order', {
        p_league: league.id, p_season: season + 1, p_team_ids: order.map((o) => o.team_id),
      }))
    }, `${season + 1} draft order set`)
  }

  const bracketView = (b, title, blurb) => {
    const rows = games.filter((g) => g.bracket === b)
    const rounds = [1, 2, 3].filter((r) => rows.some((g) => g.round === r) || r === 1)
    const byeSeeds = seeds.filter((s) => s.bracket === b && s.seed <= 2).sort((x, y) => x.seed - y.seed)
    return (
      <Card title={title} subtitle={blurb}>
        {!built ? <Empty>No bracket yet.</Empty> : (
          <div className="space-y-4">
            {[1, 2, 3].map((r) => {
              const list = rows.filter((g) => g.round === r)
              if (!list.length && r > 1) return null
              return (
                <div key={r}>
                  <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted">
                    {ROUND_NAMES[r]}{list[0] && <span className="normal-case">· week {list[0].week}</span>}
                  </div>
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {r === 1 && byeSeeds.map((s) => (
                      <li key={s.team_id} className="flex items-center justify-between rounded-lg border border-dashed border-line bg-mist px-3 py-2 text-sm">
                        <span className={s.team_id === myTeam?.id ? 'text-brand-dark' : ''}>
                          <span className="mr-2 font-display text-brand-dark">{s.seed}</span>{nameOf(s.team_id)}
                        </span>
                        <Badge tone="gold">Bye</Badge>
                      </li>
                    ))}
                    {list.map((g) => <Game key={g.matchup_id} g={g} nameOf={nameOf} seedOf={seedOf} mine={myTeam?.id} />)}
                  </ul>
                </div>
              )
            })}
          </div>
        )}
      </Card>
    )
  }

  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      <Card
        title="Playoffs"
        subtitle="Playoff games are NFL weeks 15, 16 and 17 (the championship is week 17). The bracket is re-seeded each round, and a tie goes to the better regular-season seed."
        action={
          <Select aria-label="Season" value={season} onChange={(e) => setSeason(Number(e.target.value))} className="!w-auto">
            {seasons.map((y) => <option key={y} value={y}>{y}{y === league.current_season ? ' (current)' : ''}</option>)}
          </Select>
        }
      >
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
          <li><span className="text-ink">Championship bracket:</span> regular-season finishers 1 to 6. The top 2 get a bye. Seeded by {seedBy}.</li>
          <li><span className="text-ink">Consolation bracket:</span> finishers 7 to 12. 7th and 8th get a bye and play the winners of 9th v 12th and 10th v 11th.</li>
          {!once && <li>The consolation winner gets the <span className="font-medium text-ink">first overall pick</span> in next year&apos;s draft.</li>}
        </ul>
        {isCommissioner && (
          <div className="mt-4 space-y-3">
            <ActionStatus error={act.error} done={act.done} />
            <div className="flex flex-wrap gap-2">
              <Button small disabled={act.busy} onClick={() => build(false)}>{built ? 'Rebuild playoffs' : 'Build playoffs'}</Button>
              {!built && (
                <Button small variant="secondary" disabled={act.busy} onClick={() => build(true)}>Build now (regular season not finished)</Button>
              )}
              {built && <Button small variant="secondary" disabled={act.busy} onClick={advance}>Advance to next round</Button>}
            </div>
            <p className="text-xs text-muted">
              Build once the regular season is over. After each round&apos;s games are final, press Advance to create the next round.
            </p>
          </div>
        )}
      </Card>

      {bracketView('championship', 'Championship bracket', 'Winner is the league champion.')}
      {bracketView('consolation', 'Consolation bracket', once ? 'For finishers 7 to 12.' : 'Winner gets the first overall pick next year.')}

      {order && !once && (
        <Card
          title={`${season + 1} draft order`}
          subtitle="From the playoff results: consolation bracket first (winner picks 1st), then the championship bracket (champion picks last). Teams that went out in the same round: the worse regular-season finish picks first."
        >
          <ol className="divide-y divide-line">
            {order.map((o) => (
              <li key={o.team_id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span className={o.team_id === myTeam?.id ? 'text-brand-dark' : ''}>
                  <span className="mr-3 inline-block w-5 font-display text-brand-dark">{o.pick}</span>{nameOf(o.team_id)}
                </span>
                <span className="text-xs text-muted">{o.note}</span>
              </li>
            ))}
          </ol>
          {isCommissioner && <div className="mt-3"><Button small disabled={act.busy} onClick={applyOrder}>Use as the {season + 1} draft order</Button></div>}
        </Card>
      )}
    </Stack>
  )
}

function Game({ g, nameOf, seedOf, mine }) {
  const hw = Number(g.home_points), aw = Number(g.away_points)
  const hs = seedOf(g.home_team_id)?.seed, as = seedOf(g.away_team_id)?.seed
  // same rule as the database: higher points win, a tie goes to the better seed
  const homeWon = g.complete && (hw > aw || (hw === aw && hs <= as))
  const awayWon = g.complete && !homeWon
  const live = !g.complete && (hw !== 0 || aw !== 0)
  return (
    <li className="rounded-lg border border-line p-3">
      <div className="mb-1 flex justify-end">
        {g.complete ? <Badge tone="neutral">Final</Badge> : live ? <Badge tone="alive">In progress</Badge> : <Badge tone="gold">Upcoming</Badge>}
      </div>
      {[[g.home_team_id, hs, hw, homeWon], [g.away_team_id, as, aw, awayWon]].map(([id, seed, pts, won], i) => (
        <div key={i} className="flex items-center justify-between py-0.5">
          <span className={`truncate ${won ? 'font-semibold' : ''} ${id === mine ? 'text-brand-dark' : ''}`}>
            <span className="mr-2 font-display text-brand-dark">{seed}</span>{nameOf(id)}
          </span>
          <span className={`font-display text-lg tabular-nums ${won ? 'text-ink' : 'text-muted'}`}>{fmt(pts)}</span>
        </div>
      ))}
    </li>
  )
}
