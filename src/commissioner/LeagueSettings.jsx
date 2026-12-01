import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, NumInput, Select, Stack, TextInput, useAction, useLeague } from '../ui'
import { toNum } from '../lib/rules'

export default function LeagueSettings() {
  const { league, teams, reload } = useLeague()
  const [name, setName] = useState(league.name)
  const [season, setSeason] = useState(String(league.current_season))
  const [numTeams, setNumTeams] = useState(String(league.num_teams))
  const [rounds, setRounds] = useState(String(league.draft_rounds))
  const [draftType, setDraftType] = useState(league.draft_type)
  const save = useAction()
  const invite = useAction()
  const [copied, setCopied] = useState(false)

  const submit = (e) => {
    e.preventDefault()
    save.run(async () => {
      const n = toNum(numTeams), r = toNum(rounds), s = toNum(season)
      if (!name.trim()) throw new Error('Give the league a name.')
      if (!n || n < 2 || n > 20) throw new Error('Number of teams must be between 2 and 20.')
      if (n < teams.length) throw new Error(`${teams.length} teams have already joined, so the league can't be smaller than that.`)
      if (!r || r < 1) throw new Error('The draft needs at least 1 round.')
      if (!s) throw new Error('Enter a valid season.')
      unwrap(await supabase.from('leagues').update({
        name: name.trim(), current_season: s, num_teams: n, draft_rounds: r, draft_type: draftType,
      }).eq('id', league.id))
      await reload()
    })
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(league.invite_code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* clipboard blocked: the code is on screen anyway */ }
  }

  const regenerate = () => {
    if (!window.confirm('Generate a new invite code? The old code will stop working.')) return
    invite.run(async () => {
      unwrap(await supabase.rpc('regenerate_invite_code', { p_league: league.id }))
      await reload()
    }, 'New invite code created')
  }

  return (
    <Stack>
      <Card title="League settings">
        <form onSubmit={submit} className="space-y-4">
          <Field label="League name"><TextInput value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Current season" hint="Moves forward automatically when you finalize keepers">
              <NumInput step="1" value={season} onChange={setSeason} />
            </Field>
            <Field label="Number of teams"><NumInput step="1" value={numTeams} onChange={setNumTeams} /></Field>
            <Field label="Draft rounds"><NumInput step="1" value={rounds} onChange={setRounds} /></Field>
            <Field label="Draft type" hint={draftType === 'snake' ? 'Order reverses every round' : 'Same order every round'}>
              <Select value={draftType} onChange={(e) => setDraftType(e.target.value)}>
                <option value="snake">Snake</option>
                <option value="linear">Linear</option>
              </Select>
            </Field>
          </div>
          <ActionStatus error={save.error} done={save.done} />
          <Button type="submit" disabled={save.busy}>{save.busy ? 'Saving…' : 'Save settings'}</Button>
        </form>
      </Card>

      <Card title="Invite code" subtitle="Friends enter this when they choose Join with an invite code.">
        <div className="flex flex-wrap items-center gap-3">
          <code className="rounded-lg bg-brand-soft px-4 py-2 font-mono text-lg tracking-widest text-brand-dark">
            {league.invite_code}
          </code>
          <Button variant="secondary" small onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>
          <Button variant="ghost" small onClick={regenerate} disabled={invite.busy}>Make a new code</Button>
        </div>
        <div className="mt-3"><ActionStatus error={invite.error} done={invite.done} /></div>
      </Card>
    </Stack>
  )
}
