import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Notice, Select, Spinner, Stack, useAction, useLeague } from '../ui'
import { useSeasons } from '../lib/seasons'

const fmt = (v) => Number(v).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2 })
const roundsFor = (n) => (n <= 1 ? 0 : n <= 2 ? 1 : n <= 4 ? 2 : 3)
/** Names depend on how many rounds the bracket has: the last round is the Final, the one before it the Semifinals. */
const roundName = (r, total) => (r === total ? 'Final' : r === total - 1 ? 'Semifinals' : `Round ${r}`)
const byeText = (n) => {
  const byes = 2 ** roundsFor(n) - n
  return byes === 0 ? 'No byes' : byes === 1 ? 'The top seed gets a bye' : `The top ${byes} seeds get a bye`
}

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
  // sizes come from the built bracket when there is one, otherwise from the league settings
  const nTeams = teams.length
  const champSize = built ? seeds.filter((x) => x.bracket === 'championship').length : Math.min(league.playoff_teams ?? 6, nTeams)
  const consOn = built ? seeds.some((x) => x.bracket === 'consolation') : league.consolation_enabled !== false
  const consSize = built ? seeds.filter((x) => x.bracket === 'consolation').length
    : (consOn ? Math.min(league.consolation_teams ?? 6, Math.max(0, nTeams - champSize)) : 0)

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
    const size = seeds.filter((s2) => s2.bracket === b).length
    const total = roundsFor(size)
    const byeSeeds = seeds.filter((s2) => s2.bracket === b && s2.seed <= 2 ** total - size).sort((x, y) => x.seed - y.seed)
    return (
      <Card title={title} subtitle={blurb}>
        {!built || size < 2 ? <Empty>No bracket yet.</Empty> : (
          <div className="space-y-4">
            {Array.from({ length: total }, (_, i) => i + 1).map((r) => {
              const list = rows.filter((g) => g.round === r)
              if (!list.length && r > 1) return null
              return (
                <div key={r}>
                  <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted">
                    {roundName(r, total)}{list[0] && <span className="normal-case">· week {list[0].week}</span>}
                  </div>
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {r === 1 && byeSeeds.map((s2) => (
                      <li key={s2.team_id} className="flex items-center justify-between rounded-lg border border-dashed border-line bg-mist px-3 py-2 text-sm">
                        <span className={s2.team_id === myTeam?.id ? 'text-brand-dark' : ''}>
                          <span className="mr-2 font-display text-brand-dark">{s2.seed}</span>{nameOf(s2.team_id)}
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
        subtitle="The championship is always NFL week 17, and earlier rounds are the weeks before it. The bracket is re-seeded each round, and a tie goes to the better regular-season seed."
        action={
          <Select aria-label="Season" value={season} onChange={(e) => setSeason(Number(e.target.value))} className="!w-auto">
            {seasons.map((y) => <option key={y} value={y}>{y}{y === league.current_season ? ' (current)' : ''}</option>)}
          </Select>
        }
      >
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
          <li><span className="text-ink">Championship bracket:</span> regular-season finishers 1 to {champSize}. {byeText(champSize)}. Seeded by {seedBy}.</li>
          {consSize >= 2 && (
            <li><span className="text-ink">Consolation bracket:</span> finishers {champSize + 1} to {champSize + consSize}. {byeText(consSize)}.</li>
          )}
          {!consOn && <li>There is no consolation bracket in this league. Teams outside the championship bracket do not play in the playoffs.</li>}
          {!once && consSize >= 2 && <li>The consolation winner gets the <span className="font-medium text-ink">first overall pick</span> in next year&apos;s draft.</li>}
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
      {consSize >= 2 && bracketView('consolation', 'Consolation bracket', once ? `For finishers ${champSize + 1} to ${champSize + consSize}.` : 'Winner gets the first overall pick next year.')}

      {order && !once && (
        <Card
          title={`${season + 1} draft order`}
          subtitle="From the playoff results: consolation bracket first (winner picks 1st), then any team that missed the playoffs, then the championship bracket (champion picks last). Teams that went out in the same round: the worse regular-season finish picks first."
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
