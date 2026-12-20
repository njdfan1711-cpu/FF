import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, Notice, NumInput, Select, Stack, TextInput, Toggle, useAction, useLeague } from '../ui'
import { tradeWindowText } from '../lib/rules'

/** Rounds for a bracket of n teams. The championship is always week 17, so 3 rounds is the most the NFL calendar allows. */
const roundsFor = (n) => (n <= 2 ? 1 : n <= 4 ? 2 : 3)
/** An ISO time as the text a datetime-local box wants, in the viewer's own time zone. */
const toLocalInput = (iso) => {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
const showWhen = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })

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
  const saveDeadline = useAction()
  const [deadline, setDeadline] = useState(toLocalInput(league.trade_deadline))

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

  const doSaveDeadline = (clear) => saveDeadline.run(async () => {
    let value = null
    if (!clear) {
      if (!deadline) throw new Error('Pick a date and time, or press Remove deadline.')
      const d = new Date(deadline)
      if (Number.isNaN(d.getTime())) throw new Error('That date and time is not valid.')
      value = d.toISOString()
    }
    unwrap(await supabase.from('leagues').update({ trade_deadline: value }).eq('id', league.id))
    if (clear) setDeadline('')
    await reload()
  }, clear ? 'Deadline removed. Trades can be proposed any time.' : 'Saved')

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
        <Card title="Trade approval duration" subtitle="How long a trade can wait for each answer: first the other GM, then you. If nobody answers in time, the trade is rejected automatically.">
          <div className="space-y-4">
            <Field label="Time to respond" hint="Whole numbers. For example 2 days, or 12 hours. The default is 2 days.">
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
            <Button disabled={saveTrades.busy} onClick={doSaveTrades}>Save approval duration</Button>
          </div>
        </Card>
      )}

      {!league.once_enabled && (
        <Card title="Trade deadline" subtitle="After this date and time nobody can propose a trade or send a counter-offer. Trades already proposed can still be answered and approved.">
          <div className="space-y-4">
            <Field label="Last moment to propose a trade" hint={`Uses your time zone. ${league.trade_deadline ? `Right now: ${showWhen(league.trade_deadline)}.` : 'Right now there is no deadline.'}`}>
              <TextInput type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
            </Field>
            <ActionStatus error={saveDeadline.error} done={saveDeadline.done} />
            <div className="flex flex-wrap gap-2">
              <Button disabled={saveDeadline.busy || !deadline} onClick={() => doSaveDeadline(false)}>Save trade deadline</Button>
              {league.trade_deadline && <Button variant="secondary" disabled={saveDeadline.busy} onClick={() => doSaveDeadline(true)}>Remove deadline</Button>}
            </div>
          </div>
        </Card>
      )}
      {noPlayoffs && league.once_enabled && <Notice tone="info">Nothing to set here for this league type.</Notice>}
    </Stack>
  )
}
