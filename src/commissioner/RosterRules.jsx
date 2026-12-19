import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, NumInput, Stack, Toggle, useAction, useLeague } from '../ui'
import { IDP_SLOT_KEYS, SLOT_KEYS, SLOT_LABELS, toNum } from '../lib/rules'

export default function RosterRules() {
  const { league, reload } = useLeague()
  const [slots, setSlots] = useState(() =>
    Object.fromEntries(SLOT_KEYS.map((k) => [k, String(league.roster_slots?.[k] ?? 0)])))
  const [irOn, setIrOn] = useState(!!league.ir_enabled)
  const [idpOn, setIdpOn] = useState(!!league.idp_enabled)
  const act = useAction()

  const n = (k) => toNum(slots[k], 0)
  const used = SLOT_KEYS.filter((k) => idpOn || !IDP_SLOT_KEYS.includes(k))
  const starters = used.filter((k) => k !== 'BN' && k !== 'IR').reduce((t, k) => t + n(k), 0)
  const total = starters + n('BN') + (irOn ? n('IR') : 0)
  const shown = used.filter((k) => k !== 'IR' || irOn)

  const flipIr = (on) => {
    setIrOn(on)
    if (on && n('IR') === 0) setSlots((p) => ({ ...p, IR: '1' }))
  }

  const save = () => act.run(async () => {
    for (const k of shown) {
      const v = toNum(slots[k])
      if (v === null || v < 0 || v > 15 || !Number.isInteger(v)) throw new Error(`${SLOT_LABELS[k]} must be a whole number from 0 to 15.`)
    }
    const next = Object.fromEntries(SLOT_KEYS.map((k) => [k, !idpOn && IDP_SLOT_KEYS.includes(k) ? 0 : n(k)]))
    unwrap(await supabase.from('leagues').update({ roster_slots: next, ir_enabled: irOn, idp_enabled: idpOn }).eq('id', league.id))
    await reload()
  })

  return (
    <Stack>
      <Card title="Lineup slots" subtitle="How many players each team starts and carries.">
        <div className="mb-5">
          <Toggle
            checked={irOn}
            onChange={flipIr}
            label="Injured reserve (IR) spot"
            hint="Off by default. When off, nobody can use an IR slot and IR does not count toward the roster limit. Turn it on to give each team IR spots."
          />
        </div>
        <div className="mb-5">
          <Toggle
            checked={idpOn}
            onChange={(on) => { setIdpOn(on); if (on && IDP_SLOT_KEYS.every((k) => n(k) === 0)) setSlots((p) => ({ ...p, DL: '1', LB: '1', DB: '1' })) }}
            label="Individual defensive players (IDP)"
            hint="Adds defensive linemen, linebackers and defensive backs to the player pool, plus DL, LB, DB and IDP flex lineup slots. Set their scoring on the Scoring screen. Run Load all NFL players once after turning this on."
          />
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {shown.map((k) => (
            <Field key={k} label={SLOT_LABELS[k]}>
              <NumInput step="1" min="0" value={slots[k]} onChange={(v) => setSlots((p) => ({ ...p, [k]: v }))} />
            </Field>
          ))}
        </div>
        <p className="mt-4 text-sm text-muted">
          {starters} starters, {total} roster spots in total{irOn ? ' (IR included)' : ' (no IR)'}. Flex can be a running back, wide receiver or tight end.{idpOn ? ' IDP flex can be a defensive lineman, linebacker or defensive back.' : ''}
          Total roster spots is also your roster limit for adds, bids and trades.
        </p>
        <div className="mt-4 space-y-3">
          <ActionStatus error={act.error} done={act.done} />
          <Button onClick={save} disabled={act.busy}>{act.busy ? 'Saving…' : 'Save lineup slots'}</Button>
        </div>
      </Card>
    </Stack>
  )
}
