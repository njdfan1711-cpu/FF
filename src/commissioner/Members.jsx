import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Stack, TextInput, useAction, useLeague } from '../ui'

export default function Members() {
  const { league, members, teams, userId, reload } = useLeague()
  const act = useAction()
  const teamOf = (uid) => teams.find((t) => t.owner_id === uid)

  return (
    <Stack>
      <Card title="Members" subtitle={`${members.length} of ${league.num_teams} spots filled`}>
        <div className="mb-3"><ActionStatus error={act.error} done={act.done} /></div>
        <ul className="divide-y divide-line">
          {members.map((m) => (
            <MemberRow
              key={`${m.user_id}-${teamOf(m.user_id)?.name}-${m.role}`}
              member={m} team={teamOf(m.user_id)} isMe={m.user_id === userId}
              league={league} act={act} reload={reload}
            />
          ))}
        </ul>
      </Card>
    </Stack>
  )
}

function MemberRow({ member, team, isMe, league, act, reload }) {
  const [name, setName] = useState(team?.name ?? '')
  const isCommish = member.role === 'commissioner'
  const who = member.profiles?.display_name ?? 'Member'

  const rename = () => act.run(async () => {
    if (!name.trim()) throw new Error('A team needs a name.')
    unwrap(await supabase.from('teams').update({ name: name.trim() }).eq('id', team.id))
    await reload()
  }, 'Team renamed')

  const setRole = (role) => act.run(async () => {
    unwrap(await supabase.rpc('set_member_role', { p_league: league.id, p_user: member.user_id, p_role: role }))
    await reload()
  }, role === 'commissioner' ? `${who} is now a commissioner` : `${who} is now a regular member`)

  const remove = () => {
    if (!window.confirm(`Remove ${who} and their team from the league? Their roster is deleted too.`)) return
    act.run(async () => {
      unwrap(await supabase.from('league_members').delete().eq('league_id', league.id).eq('user_id', member.user_id))
      if (team) unwrap(await supabase.from('teams').delete().eq('id', team.id))
      await reload()
    }, `${who} removed`)
  }

  return (
    <li className="space-y-2 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{who}{isMe && ' (you)'}</span>
        {isCommish && <Badge tone="brand">Commissioner</Badge>}
      </div>
      {team && (
        <div className="flex gap-2">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} aria-label={`Team name for ${who}`} />
          <Button variant="secondary" small onClick={rename} disabled={act.busy || name.trim() === team.name}>Rename</Button>
        </div>
      )}
      {!isMe && (
        <div className="flex flex-wrap gap-2">
          {isCommish
            ? <Button variant="secondary" small onClick={() => setRole('member')} disabled={act.busy}>Make regular member</Button>
            : <Button variant="secondary" small onClick={() => setRole('commissioner')} disabled={act.busy}>Make commissioner</Button>}
          <Button variant="ghost" small onClick={remove} disabled={act.busy} className="!text-out">Remove from league</Button>
        </div>
      )}
    </li>
  )
}
