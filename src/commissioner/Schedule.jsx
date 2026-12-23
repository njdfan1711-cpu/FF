import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Field, NumInput, Notice, Select, Spinner, Stack, Toggle, useAction, useLeague } from '../ui'
import { toNum, divisionsActive } from '../lib/rules'

export default function Schedule() {
  const { league, teams, reload } = useLeague()
  const [season, setSeason] = useState(league.current_season)
  const [weeks, setWeeks] = useState(String(league.regular_season_weeks))
  const [shuffle, setShuffle] = useState(true)
  const [matchups, setMatchups] = useState(null)
  const [week, setWeek] = useState(1)
  const act = useAction()
  const usesDivisions = divisionsActive(league)
  const missingDivision = usesDivisions ? teams.filter((t) => !t.division_id).length : 0

  const name = (id) => teams.find((t) => t.id === id)?.name ?? 'Team'

  const load = useCallback(async () => {
    try {
      setMatchups(unwrap(await supabase.from('matchups').select('id, week, home_team_id, away_team_id')
        .eq('league_id', league.id).eq('season', season).order('week')))
    } catch (e) {
      act.setError(e.message)
      setMatchups([])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [league.id, season])

  useEffect(() => { setMatchups(null); load() }, [load])

  if (matchups === null) return <Spinner />

  const built = matchups.length > 0
  const maxWeek = built ? Math.max(...matchups.map((m) => m.week)) : 0
  const thisWeek = matchups.filter((m) => m.week === week)
  const playing = new Set(thisWeek.flatMap((m) => [m.home_team_id, m.away_team_id]))
  const byes = teams.filter((t) => !playing.has(t.id))

  const generate = () => {
    const n = toNum(weeks)
    if (!Number.isInteger(n) || n < 1 || n > 18) { act.setError('Choose a whole number of weeks from 1 to 18.'); return }
    if (built && !window.confirm('Replace the existing schedule? Every matchup for this season is rebuilt.')) return
    act.run(async () => {
      unwrap(await supabase.rpc('generate_schedule', { p_league: league.id, p_season: season, p_weeks: n, p_shuffle: shuffle }))
      if (n !== league.regular_season_weeks) {
        unwrap(await supabase.from('leagues').update({ regular_season_weeks: n }).eq('id', league.id))
        await reload()
      }
      setWeek(1)
      await load()
    }, 'Schedule built')
  }

  const clear = () => {
    if (!window.confirm('Delete every matchup for this season?')) return
    act.run(async () => {
      unwrap(await supabase.rpc('clear_schedule', { p_league: league.id, p_season: season }))
      await load()
    }, 'Schedule cleared')
  }

  return (
    <Stack>
      <Card
        title="Build the schedule"
        subtitle="Everyone plays everyone in turn (round robin). If there are more weeks than opponents, the cycle repeats. With an odd number of teams, one team has a bye each week."
        action={
          <Select aria-label="Season" value={season} onChange={(e) => setSeason(Number(e.target.value))} className="!w-auto">
            {[league.current_season + 1, league.current_season, league.current_season - 1, league.current_season - 2].map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </Select>
        }
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Regular season weeks" hint="Weeks 1 through this number">
            <NumInput step="1" min="1" max="18" value={weeks} onChange={setWeeks} />
          </Field>
          <div className="self-end">
            <Toggle checked={shuffle} onChange={setShuffle} label="Randomize matchups" hint="Off keeps teams in the order they joined" />
          </div>
        </div>
        <div className="mt-4 space-y-3">
          {teams.length < 2 && <Notice tone="warn">At least 2 teams must have joined.</Notice>}
          {usesDivisions && missingDivision === 0 && (
            <Notice tone="info">Divisions are on. {league.division_games === 2 ? 'Division opponents play twice: everyone plays everyone once, then a block of division rematches. ' : 'Division opponents play once, like a normal round robin. '}With fewer weeks than that, the games with the most division opponents come first. Change this in the Divisions section.</Notice>
          )}
          {missingDivision > 0 && <Notice tone="warn">{missingDivision} {missingDivision === 1 ? 'team is' : 'teams are'} not in a division. Assign every team in the Divisions section first, or turn divisions off.</Notice>}
          <ActionStatus error={act.error} done={act.done} />
          <div className="flex flex-wrap gap-2">
            <Button onClick={generate} disabled={act.busy || teams.length < 2 || missingDivision > 0}>{built ? 'Rebuild schedule' : 'Build schedule'}</Button>
            {built && <Button variant="ghost" className="!text-out" onClick={clear} disabled={act.busy}>Clear schedule</Button>}
          </div>
        </div>
      </Card>

      <Card title="Matchups by week" subtitle="Change who plays whom for any week. A team can only play once per week.">
        {!built ? <Empty>No schedule yet for {season}.</Empty> : (
          <>
            <div className="mb-3 flex items-center gap-3">
              <Select aria-label="Week" value={week} onChange={(e) => setWeek(Number(e.target.value))} className="!w-auto">
                {Array.from({ length: maxWeek }, (_, i) => i + 1).map((w) => <option key={w} value={w}>Week {w}</option>)}
              </Select>
              {byes.length > 0 && <Badge tone="gold">Bye: {byes.map((t) => t.name).join(', ')}</Badge>}
            </div>
            <ul className="space-y-3">
              {thisWeek.map((m) => (
                <MatchupRow key={`${m.id}-${m.home_team_id}-${m.away_team_id}`} m={m} teams={teams} act={act} onSaved={load} name={name} />
              ))}
            </ul>
          </>
        )}
      </Card>
    </Stack>
  )
}

function MatchupRow({ m, teams, act, onSaved }) {
  const [home, setHome] = useState(m.home_team_id)
  const [away, setAway] = useState(m.away_team_id)
  const dirty = home !== m.home_team_id || away !== m.away_team_id
  const save = () => act.run(async () => {
    if (home === away) throw new Error('A team can’t play itself.')
    unwrap(await supabase.from('matchups').update({ home_team_id: home, away_team_id: away }).eq('id', m.id))
    await onSaved()
  }, 'Matchup updated')
  return (
    <li className="flex flex-wrap items-center gap-2">
      <Select aria-label="Team one" value={home} onChange={(e) => setHome(e.target.value)} className="!w-auto min-w-36 flex-1">
        {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </Select>
      <span className="text-sm text-muted">vs</span>
      <Select aria-label="Team two" value={away} onChange={(e) => setAway(e.target.value)} className="!w-auto min-w-36 flex-1">
        {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </Select>
      <Button small onClick={save} disabled={!dirty || act.busy}>Save</Button>
    </li>
  )
}
