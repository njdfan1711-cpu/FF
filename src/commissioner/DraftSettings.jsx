import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, Notice, NumInput, Select, Stack, useAction, useLeague } from '../ui'

const MODES = [
  ['live', 'Live draft room', 'Everyone picks in the app, with a pick clock and auto-pick.'],
  ['offline', 'Offline draft', 'You hold the draft in person or on a call. The commissioner enters the picks in the app. No pick clock, no auto-pick.'],
  ['auction', 'Auction draft', 'Every team has a budget. Teams take turns nominating players, everyone bids, and the high bidder wins.'],
]

export default function DraftSettings() {
  const { league, reload } = useLeague()
  const [mode, setMode] = useState(league.draft_mode ?? 'live')
  const [budget, setBudget] = useState(String(league.auction_budget ?? 200))
  const [minBid, setMinBid] = useState(String(league.auction_min_bid ?? 1))
  const [nomSecs, setNomSecs] = useState(String(league.auction_nomination_seconds ?? 45))
  const [bidSecs, setBidSecs] = useState(String(league.auction_bid_seconds ?? 20))
  const act = useAction()

  if (league.draft_mode === undefined) return <Notice tone="warn">Run database file 26 in Supabase first, then reload.</Notice>

  const save = () => act.run(async () => {
    const patch = { draft_mode: mode }
    if (mode === 'auction') {
      const b = Number(budget), m = Number(minBid), n = Number(nomSecs), c = Number(bidSecs)
      if (!Number.isInteger(b) || b < 1) throw new Error('The budget has to be a whole number, 1 or more.')
      if (!Number.isInteger(m) || m < 1) throw new Error('The minimum bid has to be a whole number, 1 or more.')
      if (b < league.draft_rounds * m) throw new Error(`The budget has to cover every roster spot at the minimum bid: ${league.draft_rounds} spots x $${m} = $${league.draft_rounds * m}.`)
      if (!Number.isInteger(n) || n < 0 || n > 600) throw new Error('The nomination time has to be 0 to 600 seconds (0 means no clock).')
      if (!Number.isInteger(c) || c < 5 || c > 300) throw new Error('The bid clock has to be 5 to 300 seconds.')
      Object.assign(patch, { auction_budget: b, auction_min_bid: m, auction_nomination_seconds: n, auction_bid_seconds: c })
    }
    unwrap(await supabase.from('leagues').update(patch).eq('id', league.id))
    await reload()
  }, 'Saved. Build the draft board under Draft order, then start the draft in the Draft room.')

  return (
    <Stack>
      <Card title="Draft type" subtitle="You can change this until the draft starts.">
        <div className="space-y-4">
          <Field label="How will your league draft?">
            <Select value={mode} onChange={(e) => setMode(e.target.value)}>
              {MODES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </Select>
          </Field>
          <p className="text-sm text-muted">{MODES.find((m) => m[0] === mode)?.[2]}</p>

          {mode === 'auction' && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Budget per team" hint="Dollars each team starts with.">
                <NumInput step="1" min="1" value={budget} onChange={setBudget} />
              </Field>
              <Field label="Minimum bid" hint="Also the most a team must keep for each empty roster spot.">
                <NumInput step="1" min="1" value={minBid} onChange={setMinBid} />
              </Field>
              <Field label="Nomination time (seconds)" hint="0 for no clock. If it runs out, the best available player goes up at the minimum bid.">
                <NumInput step="1" min="0" value={nomSecs} onChange={setNomSecs} />
              </Field>
              <Field label="Bid clock (seconds)" hint="Restarts after every bid. When it hits zero the high bidder wins.">
                <NumInput step="1" min="5" value={bidSecs} onChange={setBidSecs} />
              </Field>
            </div>
          )}
          <ActionStatus error={act.error} done={act.done} />
          <Button disabled={act.busy} onClick={save}>Save draft type</Button>
        </div>
      </Card>
      {mode === 'auction' && (
        <Notice tone="info">
          An auction fills the same roster spots as the draft rounds ({league.draft_rounds} per team). Teams nominate in the draft order, and a team with a full roster is skipped.
          Keepers are not charged against the budget. In a dynasty league the winning bid becomes the player&apos;s salary.
        </Notice>
      )}
      {mode === 'offline' && (
        <Notice tone="info">
          In the Draft room you can paste the whole result in order, or enter picks one at a time. GMs see the board fill in but cannot pick.
        </Notice>
      )}
    </Stack>
  )
}
