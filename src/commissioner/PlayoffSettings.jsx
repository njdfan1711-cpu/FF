import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, Notice, NumInput, Select, Stack, Toggle, useAction, useLeague } from '../ui'
import { tradeWindowText } from '../lib/rules'

/** Rounds for a bracket of n teams. The championship is always week 17, so 3 rounds is the most the NFL calendar allows. */
const roundsFor = (n) => (n <= 2 ? 1 : n <= 4 ? 2 : 3)
const describeBracket = (n) => {
  const rounds = roundsFor(n)
  const byes = 2 ** rounds - n
  const first = 17 - rounds + 1
  const bye = byes === 0 ? 'no byes' : byes === 1 ? 'the top seed gets a bye' : `the top ${byes} seeds get a bye`
  return `${n} teams, ${rounds} ${rounds === 1 ? 'round' : 'rounds'} starting week ${first}, ${bye}`
}

export default function PlayoffSettings() {
  const { league, teams, reload } = useLeague()
  const noPlayoffs = !!league.guillotine_enabled
  const [two, setTwo] = useState(league.consolation_enabled !== false)
  const [pt, setPt] = useState(String(league.playoff_teams ?? 6))
  const [ct, setCt] = useState(String(league.consolation_teams ?? 6))
  const hours = Number(league.trade_expiry_hours ?? 48)
  const [unit, setUnit] = useState(hours % 24 === 0 ? 'days' : 'hours')
  const [amount, setAmount] = useState(String(hours % 24 === 0 ? hours / 24 : hours))
  const savePlayoffs = useAction()
  const saveTrades = useAction()

  const n = teams.length
  const p = Math.min(Number(pt) || 0, n)
  const c = two ? Math.min(Number(ct) || 0, Math.max(0, n - p)) : 0

  const doSavePlayoffs = () => savePlayoffs.run(async () => {
    const a = Number(pt), b = Number(ct)
    if (!Number.isInteger(a) || a < 2 || a > 8) throw new Error('The championship bracket needs 2 to 8 teams.')
    if (two && (!Number.isInteger(b) || b < 2 || b > 8)) throw new Error('The consolation bracket needs 2 to 8 teams.')
    if (a > n) throw new Error(`Your league only has ${n} teams.`)
    unwrap(await supabase.from('leagues').update({
      playoff_teams: a, consolation_enabled: two, consolation_teams: two ? b : (league.consolation_teams ?? 6),
    }).eq('id', league.id))
    await reload()
  }, 'Saved. Rebuild the playoffs on the Playoffs tab for this to apply to a bracket that already exists.')

  const doSaveTrades = () => saveTrades.run(async () => {
    const a = Number(amount)
    const h = unit === 'days' ? a * 24 : a
    if (!Number.isInteger(h) || h < 1 || h > 720) throw new Error('Use a whole number from 1 hour up to 30 days.')
    unwrap(await supabase.from('leagues').update({ trade_expiry_hours: h }).eq('id', league.id))
    await reload()
  }, 'Saved. Trades already waiting keep the deadline they were sent with.')

  const previewHours = (unit === 'days' ? Number(amount) * 24 : Number(amount)) || 0

  return (
    <Stack>
      {!noPlayoffs && (
        <Card title="Playoff format" subtitle="Playoff games are NFL weeks 15 to 17, and the championship is always week 17.">
          <div className="space-y-4">
            <Toggle
              checked={two}
              onChange={setTwo}
              label="Consolation bracket"
              hint="On: two brackets, and the consolation winner picks first in next year's draft. Off: one championship bracket, and teams that miss it do not play."
            />
            <Field label="Teams in the championship bracket" hint="2 to 8. Seeded by the regular season. When the number is not 2, 4 or 8, the top seeds get byes.">
              <NumInput step="1" min="2" max="8" value={pt} onChange={setPt} />
            </Field>
            {two && (
              <Field label="Teams in the consolation bracket" hint="2 to 8. These are the next finishers after the championship bracket, so it holds fewer teams if your league is small.">
                <NumInput step="1" min="2" max="8" value={ct} onChange={setCt} />
              </Field>
            )}
            {p >= 2 && (
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
                <li><span className="text-ink">Championship:</span> {describeBracket(p)}.</li>
                {two && c >= 2 && <li><span className="text-ink">Consolation:</span> {describeBracket(c)}.</li>}
                {two && c < 2 && <li>Your league has no room for a consolation bracket of 2 or more teams with these numbers.</li>}
                {n - p - c > 0 && <li>{n - p - c} {n - p - c === 1 ? 'team misses' : 'teams miss'} both brackets.</li>}
              </ul>
            )}
            <ActionStatus error={savePlayoffs.error} done={savePlayoffs.done} />
            <Button disabled={savePlayoffs.busy} onClick={doSavePlayoffs}>Save playoff format</Button>
          </div>
        </Card>
      )}

      {!league.once_enabled && (
        <Card title="Trade deadline" subtitle="How long a GM has to answer a trade, and then how long you have to approve it.">
          <div className="space-y-4">
            <Field label="Response window" hint="Whole numbers. For example 2 days, or 12 hours. The default is 2 days.">
              <div className="flex gap-2">
                <NumInput step="1" min="1" value={amount} onChange={setAmount} />
                <Select aria-label="Unit" value={unit} onChange={(e) => setUnit(e.target.value)} className="!w-auto">
                  <option value="days">days</option>
                  <option value="hours">hours</option>
                </Select>
              </div>
            </Field>
            {previewHours > 0 && <p className="text-sm text-muted">A trade not answered within {tradeWindowText(previewHours)} is cancelled automatically.</p>}
            <ActionStatus error={saveTrades.error} done={saveTrades.done} />
            <Button disabled={saveTrades.busy} onClick={doSaveTrades}>Save trade deadline</Button>
          </div>
        </Card>
      )}
      {noPlayoffs && league.once_enabled && <Notice tone="info">Nothing to set here for this league type.</Notice>}
    </Stack>
  )
}
