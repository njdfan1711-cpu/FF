import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Notice, useAction, useLeague } from '../ui'

const OPTIONS = [
  { id: 'standard', label: 'Standard', hint: 'Draft and rosters. (Guillotine for a standard league is in the Guillotine section.)' },
  { id: 'points', label: 'Start ’em once: season points', hint: 'No schedule. Points add up each week, then the usual playoff brackets in Weeks 15–17.' },
  { id: 'h2h', label: 'Start ’em once: head-to-head', hint: 'Weekly matchups and records, normal playoff rules. Build the schedule in the Schedule section.' },
  { id: 'guillotine', label: 'Start ’em once: guillotine', hint: 'No schedule or playoffs. The lowest score is cut until one team is left.' },
]

export default function FormatSettings() {
  const { league, reload, refreshGuillotine } = useLeague()
  const current = !league.once_enabled ? 'standard' : league.guillotine_enabled ? 'guillotine' : league.once_head_to_head ? 'h2h' : 'points'
  const [format, setFormat] = useState(current)
  const act = useAction()

  if (league.once_enabled === undefined) return <Notice tone="warn">Run database file 23 in Supabase first, then reload.</Notice>

  const save = () => {
    const switching = (format === 'standard') !== (current === 'standard')
    if (switching && !window.confirm('Switch the league format? Lineups already set for this season’s upcoming games are cleared.')) return
    const once = format !== 'standard'
    act.run(async () => {
      const patch = { once_enabled: once, once_head_to_head: format === 'h2h' }
      if (once) patch.guillotine_enabled = format === 'guillotine'
      else if (current === 'guillotine') patch.guillotine_enabled = false
      unwrap(await supabase.from('leagues').update(patch).eq('id', league.id))
      await reload()
      refreshGuillotine?.()
    }, 'Format saved')
  }

  return (
    <Card title="League format" subtitle="In Start ’em once there is no draft. GMs start any player they like, but only once per season, and two GMs can use the same player.">
      <fieldset className="space-y-2">
        {OPTIONS.map((o) => (
          <label key={o.id} className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${format === o.id ? 'border-brand bg-brand-soft/60' : 'border-line'}`}>
            <input type="radio" name="format" className="mt-1" checked={format === o.id} onChange={() => setFormat(o.id)} />
            <span><span className="block text-sm font-medium text-ink">{o.label}</span><span className="block text-xs text-muted">{o.hint}</span></span>
          </label>
        ))}
      </fieldset>
      <p className="mt-3 text-xs text-muted">Starting slots come from the Lineup slots section (bench and IR are ignored). The format can’t move between Standard and Start ’em once after this season’s lineups have started playing.</p>
      <div className="mt-3 space-y-3">
        <ActionStatus error={act.error} done={act.done} />
        <Button onClick={save} disabled={act.busy || format === current}>{act.busy ? 'Saving…' : 'Save format'}</Button>
      </div>
    </Card>
  )
}
