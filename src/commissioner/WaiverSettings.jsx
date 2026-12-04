import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, Notice, NumInput, Stack, Toggle, useAction, useLeague } from '../ui'

export default function WaiverSettings() {
  const { league, reload } = useLeague()
  const [blind, setBlind] = useState(!!league.waiver_blind_bid)
  const [budget, setBudget] = useState(String(league.waiver_budget ?? 100))
  const [maxPicks, setMaxPicks] = useState(String(league.max_picks_per_team ?? 16))
  const save = useAction()
  const run = useAction()

  const saveSettings = () => save.run(async () => {
    const b = Number(budget), m = Number(maxPicks)
    if (!Number.isInteger(b) || b < 0) throw new Error('The budget has to be a whole number, 0 or more.')
    if (!Number.isInteger(m) || m < 1) throw new Error('Max picks per team has to be at least 1.')
    unwrap(await supabase.from('leagues').update({ waiver_blind_bid: blind, waiver_budget: b, max_picks_per_team: m }).eq('id', league.id))
    await reload()
  }, 'Saved')

  const processNow = () => {
    if (!window.confirm('Run this week’s bid settlement now? Bids on players whose games have started stay pending until they unlock.')) return
    run.run(async () => {
      const n = unwrap(await supabase.rpc('settle_waivers_now', { p_league: league.id }))
      return n
    }, 'Bids settled and lineups copied to the new week')
  }

  return (
    <Stack>
      <Card title="Free agency and waivers" subtitle="Changes take effect right away for everyone.">
        <div className="space-y-4">
          <Toggle
            checked={blind}
            onChange={setBlind}
            label="Free agent blind bidding"
            hint="Off: every add is first come, first served. On: GMs can also bid secret amounts from a budget, settled Tuesday at 12:00 AM Eastern. After that run, any unlocked player can be added for free."
          />
          <Field label="Budget per GM each season" hint="Used only when blind bidding is on. Default 100.">
            <NumInput step="1" min="0" value={budget} onChange={setBudget} />
          </Field>
          <Field label="Max draft picks a team can hold" hint="Applies to trades. Default 16.">
            <NumInput step="1" min="1" value={maxPicks} onChange={setMaxPicks} />
          </Field>
          <ActionStatus error={save.error} done={save.done} />
          <Button disabled={save.busy} onClick={saveSettings}>Save</Button>
        </div>
      </Card>
      {league.waiver_blind_bid && (
        <Card title="Settle bids now" subtitle="Bids settle by themselves every Tuesday at 12:00 AM Eastern. Use this only to run them early.">
          <ActionStatus error={run.error} done={run.done} />
          <Button variant="secondary" disabled={run.busy} onClick={processNow}>Settle pending bids</Button>
        </Card>
      )}
      <Notice tone="info">
        Roster size is the total of every slot on the Lineup slots screen (starters and bench, plus IR only if IR is turned on). Make that total your roster limit.
        Players are locked from kickoff until Tuesday 12:00 AM Eastern, and GMs can&apos;t add, drop, bid on or trade a locked player.
      </Notice>
    </Stack>
  )
}
