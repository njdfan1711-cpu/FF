import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Empty, Notice, Select, Spinner, Stack, TextInput, Toggle, Field, useAction, useLeague } from '../ui'
import { divisionsActive } from '../lib/rules'

export default function Divisions() {
  const { league, teams, reload } = useLeague()
  const [divs, setDivs] = useState(null)
  const [newName, setNewName] = useState('')
  const settings = useAction()
  const edit = useAction()

  const load = useCallback(async () => {
    try {
      setDivs(unwrap(await supabase.from('divisions').select('id, name, sort_order').eq('league_id', league.id).order('sort_order').order('name')))
    } catch (e) {
      edit.setError(e.message)
      setDivs([])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [league.id])
  useEffect(() => { load() }, [load])

  if (league.divisions_enabled === undefined) return <Notice tone="warn">Run database file 30 in Supabase first, then reload.</Notice>
  if (divs === null) return <Spinner />

  const noSchedule = league.guillotine_enabled || (league.once_enabled && !league.once_head_to_head)
  const active = divisionsActive(league)
  const sizeOf = (id) => teams.filter((t) => t.division_id === id).length
  const unassigned = teams.filter((t) => !t.division_id || !divs.some((d) => d.id === t.division_id))
  const sizes = divs.map((d) => sizeOf(d.id)).filter((n) => n > 0)
  const uneven = sizes.length > 1 && Math.max(...sizes) !== Math.min(...sizes)

  const patch = (p, msg) => settings.run(async () => {
    unwrap(await supabase.from('leagues').update(p).eq('id', league.id))
    await reload()
  }, msg)

  const add = () => edit.run(async () => {
    unwrap(await supabase.rpc('division_save', { p_league: league.id, p_id: null, p_name: newName }))
    setNewName('')
    await load()
  }, 'Division added')

  const rename = (id, name) => edit.run(async () => {
    unwrap(await supabase.rpc('division_save', { p_league: league.id, p_id: id, p_name: name }))
    await load()
  }, 'Division renamed')

  const remove = (d) => {
    if (!window.confirm(`Delete ${d.name}? Its teams become unassigned.`)) return
    edit.run(async () => {
      unwrap(await supabase.rpc('division_delete', { p_division: d.id }))
      await load()
      await reload()
    }, 'Division deleted')
  }

  const assign = (teamId, divisionId) => edit.run(async () => {
    unwrap(await supabase.rpc('team_set_division', { p_team: teamId, p_division: divisionId || null }))
    await reload()
  }, 'Saved')

  const randomize = () => {
    if (!window.confirm('Deal every team into a random division? Current assignments are replaced.')) return
    edit.run(async () => {
      unwrap(await supabase.rpc('divisions_randomize', { p_league: league.id }))
      await reload()
    }, 'Teams assigned at random')
  }

  return (
    <Stack>
      {noSchedule && <Notice tone="info">This league type has no schedule, so divisions are not used.</Notice>}

      <Card title="Divisions" subtitle="Group teams into divisions. Standings are grouped by division, and the schedule can give division opponents extra games.">
        <div className="space-y-4">
          <Toggle checked={!!league.divisions_enabled} onChange={(v) => patch({ divisions_enabled: v }, v ? 'Divisions on' : 'Divisions off')}
            label="Use divisions" hint="Off by default. Turning it off keeps your divisions saved." disabled={settings.busy || noSchedule} />
          <Field label="Games against each division opponent" hint="1 builds a normal round robin. 2 adds a block of division-only rematches at the end of the season (default).">
            <Select value={league.division_games ?? 2} disabled={settings.busy}
              onChange={(e) => patch({ division_games: Number(e.target.value) }, 'Saved. Rebuild the schedule for this to apply.')} className="!w-auto">
              <option value={1}>1 game</option>
              <option value={2}>2 games</option>
            </Select>
          </Field>
          <Toggle checked={!!league.division_winners_playoff} onChange={(v) => patch({ division_winners_playoff: v }, 'Saved. Rebuild the playoffs for this to apply to a bracket that already exists.')}
            label="Division winners are guaranteed a playoff spot" hint="Off by default. When on, division winners get the top seeds, best record first. If the championship bracket is smaller than the number of divisions, the best winners fill it." disabled={settings.busy} />
          <ActionStatus error={settings.error} done={settings.done} />
        </div>
      </Card>

      <Card title="Your divisions" subtitle="Any number of divisions, in any sizes.">
        {divs.length === 0 && <Empty>No divisions yet. Add at least 2.</Empty>}
        <ul className="space-y-2">
          {divs.map((d) => <DivisionRow key={`${d.id}-${d.name}`} d={d} size={sizeOf(d.id)} busy={edit.busy} onRename={rename} onDelete={remove} />)}
        </ul>
        <div className="mt-3 flex flex-wrap gap-2">
          <TextInput aria-label="New division name" placeholder="Division name" value={newName} maxLength={40} onChange={(e) => setNewName(e.target.value)} className="min-w-40 flex-1" />
          <Button onClick={add} disabled={edit.busy || !newName.trim()}>Add division</Button>
        </div>
      </Card>

      <Card title="Team assignments" subtitle="Pick each team's division, or deal everyone out at random.">
        <ul className="space-y-2">
          {teams.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-36 flex-1 truncate text-sm font-medium">{t.name}</span>
              <Select aria-label={`Division for ${t.name}`} value={divs.some((d) => d.id === t.division_id) ? t.division_id : ''}
                onChange={(e) => assign(t.id, e.target.value)} disabled={edit.busy} className="!w-auto min-w-40">
                <option value="">Unassigned</option>
                {divs.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </li>
          ))}
        </ul>
        <div className="mt-3 space-y-3">
          {active && unassigned.length > 0 && <Notice tone="warn">{unassigned.length} {unassigned.length === 1 ? 'team is' : 'teams are'} not in a division yet. Every team needs one before the schedule can be built.</Notice>}
          {uneven && <Notice tone="info">Divisions have different sizes ({divs.filter((d) => sizeOf(d.id) > 0).map((d) => `${d.name}: ${sizeOf(d.id)}`).join(', ')}). That works, but teams in smaller divisions meet their division opponents fewer times, so records are a little less comparable.</Notice>}
          <p className="text-xs text-muted">Divisions follow a team’s current assignment, so past seasons show today’s divisions. Changing divisions after the schedule is built does not change the schedule; rebuild it to apply.</p>
          <ActionStatus error={edit.error} done={edit.done} />
          <Button variant="ghost" onClick={randomize} disabled={edit.busy || divs.length < 2}>Randomize teams</Button>
        </div>
      </Card>
    </Stack>
  )
}

function DivisionRow({ d, size, busy, onRename, onDelete }) {
  const [name, setName] = useState(d.name)
  return (
    <li className="flex flex-wrap items-center gap-2">
      <TextInput aria-label="Division name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} className="min-w-40 flex-1" />
      <span className="text-xs text-muted">{size} {size === 1 ? 'team' : 'teams'}</span>
      <Button small onClick={() => onRename(d.id, name)} disabled={busy || !name.trim() || name.trim() === d.name}>Save</Button>
      <Button small variant="ghost" className="!text-out" onClick={() => onDelete(d)} disabled={busy}>Delete</Button>
    </li>
  )
}
