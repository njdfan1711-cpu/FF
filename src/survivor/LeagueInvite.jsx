import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, TextInput, useAction } from '../ui'

/** The hook from Survivor into fantasy: join the organizer's league, or start one. */
export default function LeagueInvite({ pool, onLeague }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(pool.name)
  const [team, setTeam] = useState('')
  const act = useAction()
  const league = pool.league

  const show = () => {
    setOpen(true)
    supabase.rpc('track_league_cta').then(() => {}) // tracking must never get in the way
  }
  const submit = (e) => {
    e.preventDefault()
    act.run(async () => {
      if (league) {
        const teamId = unwrap(await supabase.rpc('join_league', { p_code: league.invite_code, p_team_name: team.trim() }))
        const row = unwrap(await supabase.from('teams').select('league_id').eq('id', teamId).single())
        return onLeague(row.league_id)
      }
      const id = unwrap(await supabase.rpc('create_league', {
        p_name: name.trim(), p_season: pool.season, p_team_name: team.trim(),
      }))
      if (pool.is_organizer) unwrap(await supabase.rpc('survivor_link_league', { p_pool: pool.id, p_league: id }))
      return onLeague(id)
    }, '')
  }

  if (league?.member) {
    return (
      <Card title={league.name} subtitle="Your group's fantasy league">
        <Button small onClick={() => onLeague(league.id)}>Open league</Button>
      </Card>
    )
  }
  return (
    <Card
      title={league ? `Join ${league.name}` : 'Play fantasy football with this group'}
      subtitle={league ? 'Your pool organizer started a fantasy league.'
        : pool.is_organizer ? 'Start a league and everyone in this pool gets a one-tap invite. Setup and drafting are free.'
        : 'Keeper, dynasty, guillotine and more. Setup and drafting are free.'}
    >
      {!open ? (
        <Button small onClick={show}>{league ? 'Join the league' : 'Start a fantasy league'}</Button>
      ) : (
        <form className="space-y-3" onSubmit={submit}>
          {!league && <Field label="League name"><TextInput required value={name} onChange={(e) => setName(e.target.value)} /></Field>}
          <Field label="Your team name"><TextInput required value={team} onChange={(e) => setTeam(e.target.value)} /></Field>
          <ActionStatus error={act.error} />
          <Button type="submit" disabled={act.busy}>{act.busy ? 'Working…' : league ? 'Join league' : 'Create league'}</Button>
        </form>
      )}
    </Card>
  )
}
