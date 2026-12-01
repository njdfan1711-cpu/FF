import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, NumInput, Stack, useAction, useLeague } from '../ui'
import { SLOT_KEYS, SLOT_LABELS, toNum } from '../lib/rules'

export default function RosterRules() {
  const { league, reload } = useLeague()
  const [slots, setSlots] = useState(() =>
    Object.fromEntries(SLOT_KEYS.map((k) => [k, String(league.roster_slots?.[k] ?? 0)])))
  const act = useAction()

  const n = (k) => toNum(slots[k], 0)
  const starters = SLOT_KEYS.filter((k) => k !== 'BN' && k !== 'IR').reduce((t, k) => t + n(k), 0)
  const total = starters + n('BN') + n('IR')

  const save = () => act.run(async () => {
    for (const k of SLOT_KEYS) {
      const v = toNum(slots[k])
      if (v === null || v < 0 || v > 15 || !Number.isInteger(v)) throw new Error(`${SLOT_LABELS[k]} must be a whole number from 0 to 15.`)
    }
    const next = Object.fromEntries(SLOT_KEYS.map((k) => [k, n(k)]))
    unwrap(await supabase.from('leagues').update({ roster_slots: next }).eq('id', league.id))
    await reload()
  })

  return (
    <Stack>
      <Card title="Lineup slots" subtitle="How many players each team starts and carries.">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {SLOT_KEYS.map((k) => (
            <Field key={k} label={SLOT_LABELS[k]}>
              <NumInput step="1" min="0" value={slots[k]} onChange={(v) => setSlots((p) => ({ ...p, [k]: v }))} />
            </Field>
          ))}
        </div>
        <p className="mt-4 text-sm text-muted">
          {starters} starters, {total} roster spots in total. Flex can be a running back, wide receiver or tight end.
        </p>
        <div className="mt-4 space-y-3">
          <ActionStatus error={act.error} done={act.done} />
          <Button onClick={save} disabled={act.busy}>{act.busy ? 'Saving…' : 'Save lineup slots'}</Button>
        </div>
      </Card>
    </Stack>
  )
}
