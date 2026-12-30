import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, NumInput, Stack, TextInput, useAction } from '../ui'

export default function LeagueGate({ session, canCancel, onCancel, onDone, onSurvivor, onMock, onGolf }) {
  const [name, setName] = useState('')
  const [season, setSeason] = useState(String(new Date().getFullYear()))
  const [teamName, setTeamName] = useState('')
  const [code, setCode] = useState('')
  const [joinTeam, setJoinTeam] = useState('')
  const create = useAction()
  const join = useAction()

  const createLeague = (e) => {
    e.preventDefault()
    create.run(async () => {
      const id = unwrap(await supabase.rpc('create_league', {
        p_name: name.trim(), p_season: Number(season), p_team_name: teamName.trim(),
      }))
      await onDone(id)
    }, '')
  }

  const joinLeague = (e) => {
    e.preventDefault()
    join.run(async () => {
      const teamId = unwrap(await supabase.rpc('join_league', {
        p_code: code.trim(), p_team_name: joinTeam.trim(),
      }))
      const team = unwrap(await supabase.from('teams').select('league_id').eq('id', teamId).single())
      await onDone(team.league_id)
    }, '')
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4 sm:p-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="font-display text-2xl font-medium tracking-wide">Get into a league</h1>
          <p className="text-sm text-muted">Signed in as {session.user.email}</p>
        </div>
        {canCancel ? (
          <Button variant="secondary" small onClick={onCancel}>Back</Button>
        ) : (
          <Button variant="secondary" small onClick={() => supabase.auth.signOut()}>Sign out</Button>
        )}
      </div>

      <Stack>
        <Card title="Golf pools" subtitle="Pick golfers for one tournament, the majors or the whole season.">
          <Button onClick={onGolf}>Play golf</Button>
        </Card>

        <Card title="Survivor pools are free" subtitle="Pick one NFL team to win each week. No league needed.">
          <Button onClick={onSurvivor}>Play Survivor</Button>
        </Card>

        <Card title="Practice with a mock draft" subtitle="Draft against computer teams, using Unlocked’s own rankings.">
          <Button onClick={onMock}>Start a mock draft</Button>
        </Card>

        <Card title="Join with an invite code" subtitle="Your commissioner can send you the code.">
          <form onSubmit={joinLeague} className="space-y-3">
            <Field label="Invite code"><TextInput required value={code} onChange={(e) => setCode(e.target.value)} /></Field>
            <Field label="Your team name"><TextInput required value={joinTeam} onChange={(e) => setJoinTeam(e.target.value)} /></Field>
            <ActionStatus error={join.error} />
            <Button type="submit" disabled={join.busy}>{join.busy ? 'Joining…' : 'Join league'}</Button>
          </form>
        </Card>

        <Card title="Start a new league" subtitle="You become the commissioner. Rules can be changed later in Commissioner tools.">
          <form onSubmit={createLeague} className="space-y-3">
            <Field label="League name"><TextInput required value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Season"><NumInput required step="1" value={season} onChange={setSeason} /></Field>
              <Field label="Your team name"><TextInput required value={teamName} onChange={(e) => setTeamName(e.target.value)} /></Field>
            </div>
            <ActionStatus error={create.error} />
            <Button type="submit" disabled={create.busy}>{create.busy ? 'Creating…' : 'Create league'}</Button>
          </form>
        </Card>
      </Stack>
    </div>
  )
}
