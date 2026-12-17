import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { callAdmin } from '../lib/admin'
import { ActionStatus, Button, Card, Field, NumInput, Notice, Stack, useAction, useLeague } from '../ui'
import { toNum } from '../lib/rules'

function Result({ data }) {
  if (!data) return null
  const lists = [['Errors', data.errors, 'error'], ['Warnings (worth a look)', data.warnings, 'warn'], ['Notes (no action needed)', data.notes, 'info'], ['Games in the last 5 days', data.games, 'info']]
  const counts = Object.entries(data).filter(([, v]) => typeof v === 'number' || typeof v === 'string')
  return (
    <div className="mt-3 space-y-2">
      <p className="text-sm text-muted">{counts.map(([k, v]) => `${k.replace(/([A-Z])/g, ' $1').toLowerCase()}: ${v}`).join(' · ')}</p>
      {lists.map(([label, items, tone]) =>
        Array.isArray(items) && items.length > 0 ? (
          <Notice key={label} tone={tone}>
            <div className="font-medium">{label}</div>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">{items.slice(0, 12).map((e, i) => <li key={i}>{e}</li>)}</ul>
            {items.length > 12 && <div className="mt-1">…and {items.length - 12} more</div>}
          </Notice>
        ) : null)}
    </div>
  )
}

export default function NflData() {
  const { league } = useLeague()
  const [year, setYear] = useState(String(league.current_season))
  const [week, setWeek] = useState('')
  const [ranks, setRanks] = useState('')
  const [out, setOut] = useState({})
  const players = useAction()
  const schedule = useAction()
  const pull = useAction()
  const rank = useAction()
  const injuries = useAction()
  const status = useAction()
  const bulk = useAction()
  const [bulkThrough, setBulkThrough] = useState('')
  const [bulkNote, setBulkNote] = useState('')

  const go = (act, key, payload, msg) => act.run(async () => {
    setOut((o) => ({ ...o, [key]: null }))
    const data = await callAdmin(payload)
    setOut((o) => ({ ...o, [key]: data }))
  }, msg)

  // Re-pull weeks 1 to N one after another (each week is its own request, so nothing times out), adding up the results
  const repullAll = () => bulk.run(async () => {
    const last = toNum(bulkThrough)
    if (!last || last < 1 || last > 18) throw new Error('Enter the last finished week, from 1 to 18.')
    setOut((o) => ({ ...o, bulk: null }))
    const total = { weeks: 0 }
    const warnings = []
    const notes = []
    const errors = []
    for (let w = 1; w <= last; w += 1) {
      setBulkNote(`Pulling week ${w} of ${last}…`)
      try {
        const d = await callAdmin({ action: 'backfillWeek', year: toNum(year), week: w })
        total.weeks += 1
        for (const [k, v] of Object.entries(d)) if (typeof v === 'number') total[k] = (total[k] ?? 0) + v
        for (const x of d.warnings ?? []) warnings.push(`Week ${w}: ${x}`)
        for (const x of d.notes ?? []) notes.push(`Week ${w}: ${x}`)
        for (const x of d.errors ?? []) errors.push(`Week ${w}: ${x}`)
      } catch (e) {
        errors.push(`Week ${w}: ${e.message}`)
      }
    }
    setBulkNote('')
    setOut((o) => ({ ...o, bulk: { ...total, warnings, notes, errors } }))
  }, 'All weeks pulled')

  const importRanks = () => rank.run(async () => {
    const rows = ranks.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const m = /^(.*?)[,\t]\s*([0-9]+(?:\.[0-9]+)?)\s*$/.exec(l)
      return m ? { name: m[1].trim(), adp: Number(m[2]) } : null
    })
    const good = rows.filter(Boolean)
    if (good.length === 0) throw new Error('No lines like "Player Name, 12.5" were found.')
    const res = unwrap(await supabase.rpc('import_player_ranks', { p_rows: good }))
    setOut((o) => ({
      ...o,
      ranks: { matched: res.matched, 'not matched': res.unmatched.length, errors: res.unmatched.map((n) => `No player named "${n}"`) },
    }))
  }, 'Rankings imported')

  return (
    <Stack>
      <Notice tone="info">
        These tools load NFL data into your league. Do 1 and 2 once before your draft; they're safe to run again any time.
      </Notice>

      <Card title="1. Load the player pool" subtitle="Every team's quarterbacks, running backs, receivers, tight ends and kickers, plus a D/ST for each of the 32 teams. This is who you can draft.">
        <ActionStatus error={players.error} done={players.done} />
        <Button onClick={() => go(players, 'players', { action: 'syncPlayers' }, 'Player pool loaded')} disabled={players.busy}>
          {players.busy ? 'Loading… (up to a minute)' : 'Load all NFL players'}
        </Button>
        <Result data={out.players} />
      </Card>

      <Card title="2. Load the NFL schedule" subtitle="Needed so weeks can be marked finished (for standings) and lineups lock at kickoff.">
        <div className="mb-3 w-40"><Field label="Season"><NumInput step="1" value={year} onChange={setYear} /></Field></div>
        <ActionStatus error={schedule.error} done={schedule.done} />
        <Button onClick={() => go(schedule, 'schedule', { action: 'syncSchedule', year: toNum(year) }, 'Schedule loaded')} disabled={schedule.busy}>
          {schedule.busy ? 'Loading…' : 'Load full season schedule'}
        </Button>
        <Result data={out.schedule} />
      </Card>

      <Card title="3. Pull stats for a week" subtitle="Use this to test scoring on a finished week, or to fix a week the live updater missed. Any warnings below mean a game's defense or kicker numbers should be double-checked.">
        <div className="mb-3 grid grid-cols-2 gap-3">
          <Field label="Season"><NumInput step="1" value={year} onChange={setYear} /></Field>
          <Field label="Week"><NumInput step="1" min="1" max="18" value={week} onChange={setWeek} /></Field>
        </div>
        <ActionStatus error={pull.error} done={pull.done} />
        <Button onClick={() => go(pull, 'pull', { action: 'backfillWeek', year: toNum(year), week: toNum(week) }, 'Stats pulled')} disabled={pull.busy || !week}>
          {pull.busy ? 'Pulling…' : 'Pull stats for this week'}
        </Button>
        <Result data={out.pull} />
      </Card>

      <Card title="Re-pull every finished week" subtitle="Use this after a new scoring item is added (completions, return yards, two-point conversions and so on). Older games were saved before those numbers were tracked, so every finished week needs to be pulled once more. It goes one week at a time and can take a few minutes. Keep this page open until it finishes.">
        <div className="mb-3 grid grid-cols-2 gap-3">
          <Field label="Season"><NumInput step="1" value={year} onChange={setYear} /></Field>
          <Field label="Last finished week"><NumInput step="1" min="1" max="18" value={bulkThrough} onChange={setBulkThrough} /></Field>
        </div>
        <ActionStatus error={bulk.error} done={bulk.done} />
        {bulkNote && <p className="mb-2 text-sm text-muted">{bulkNote}</p>}
        <Button onClick={repullAll} disabled={bulk.busy || !bulkThrough}>{bulk.busy ? 'Pulling…' : 'Re-pull weeks 1 to ' + (bulkThrough || '…')}</Button>
        <Result data={out.bulk} />
      </Card>

      <Card title="Live data check" subtitle="Is live scoring working? Shows when ESPN was last asked for scores and, for each recent game, whether its stats are saved. Run this if a finished game is missing stats.">
        <ActionStatus error={status.error} done={status.done} />
        <Button onClick={() => go(status, 'status', { action: 'liveStatus' }, 'Checked')} disabled={status.busy}>
          {status.busy ? 'Checking…' : 'Check live data'}
        </Button>
        <Result data={out.status} />
      </Card>

      <Card title="Injury and suspension flags" subtitle="Updates the red Q / D / O / IR / SUSP pills from ESPN's injury report. This also runs by itself about once an hour while the site is being polled, so you only need this to refresh right now.">
        <ActionStatus error={injuries.error} done={injuries.done} />
        <Button onClick={() => go(injuries, 'injuries', { action: 'refreshInjuries' }, 'Injury flags updated')} disabled={injuries.busy}>
          {injuries.busy ? 'Updating…' : 'Refresh injury flags'}
        </Button>
        <Result data={out.injuries} />
      </Card>

      <Card title="4. Player rankings (optional)" subtitle="Paste one player per line as “Name, rank”. Lower numbers show first in the draft room and are used when the pick clock auto-picks. Team defenses are named like “Kansas City Chiefs D/ST”.">
        <textarea
          rows={6}
          value={ranks}
          onChange={(e) => setRanks(e.target.value)}
          placeholder={'Christian McCaffrey, 1.2\nJustin Jefferson, 2.5'}
          className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm focus:border-brand"
          aria-label="Player rankings"
        />
        <div className="mt-3"><ActionStatus error={rank.error} done={rank.done} /></div>
        <Button onClick={importRanks} disabled={rank.busy || !ranks.trim()}>{rank.busy ? 'Importing…' : 'Import rankings'}</Button>
        <Result data={out.ranks} />
      </Card>
    </Stack>
  )
}
