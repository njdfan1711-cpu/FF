import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Empty, Field, Notice, NumInput, Select, Spinner, Stack, Tabs, TextInput, useAction } from '../ui'
import Pool from './Pool'

const shortDate = (s) => new Date(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

// asks the server to refresh golf data; it ignores calls made less than a minute apart
export async function pingGolf() {
  const { data } = await supabase.auth.getSession()
  if (!data.session) return
  await fetch('/api/golf', { method: 'POST', headers: { Authorization: `Bearer ${data.session.access_token}` } }).catch(() => {})
}

export default function GolfApp({ session, onExit }) {
  const [pools, setPools] = useState(null)
  const [poolId, setPoolId] = useState('')
  const [tab, setTab] = useState('pool')
  const [error, setError] = useState('')

  const loadPools = useCallback(async (select) => {
    try {
      const rows = unwrap(await supabase.rpc('golf_my_pools'))
      setPools(rows)
      setPoolId((cur) => select || cur || rows[0]?.id || '')
      setError('')
    } catch (e) { setError(e.message) }
  }, [])
  useEffect(() => { loadPools() }, [loadPools])

  if (error && !pools) return <div className="mx-auto max-w-md space-y-3 p-6"><Notice tone="error">{error}</Notice><Button onClick={() => loadPools()}>Try again</Button><Button variant="secondary" onClick={onExit}>Back</Button></div>
  if (!pools) return <Spinner />
  const current = !pools.length ? 'new' : tab

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-medium tracking-wide">Golf</h1>
        <Button variant="secondary" small onClick={onExit}>Football</Button>
      </div>
      {pools.length > 0 && <Tabs tabs={[{ id: 'pool', label: 'My pool' }, { id: 'new', label: 'Start or join' }]} value={current} onChange={setTab} />}
      {current === 'pool' && (
        <>
          {pools.length > 1 && (
            <Select aria-label="Choose pool" value={poolId} onChange={(e) => setPoolId(e.target.value)}>
              {pools.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.season})</option>)}
            </Select>
          )}
          {poolId && <Pool key={poolId} poolId={poolId} userId={session.user.id} />}
        </>
      )}
      {current === 'new' && <StartOrJoin onDone={async (id) => { await loadPools(id); setTab('pool') }} />}
    </div>
  )
}

function StartOrJoin({ onDone }) {
  const [code, setCode] = useState('')
  const join = useAction()
  return (
    <Stack>
      <Card title="Join a golf pool">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); join.run(async () => onDone(unwrap(await supabase.rpc('golf_join', { p_code: code }))), '') }}>
          <Field label="Pool code"><TextInput required value={code} onChange={(e) => setCode(e.target.value)} /></Field>
          <ActionStatus error={join.error} />
          <Button type="submit" disabled={join.busy}>{join.busy ? 'Joining…' : 'Join pool'}</Button>
        </form>
      </Card>
      <CreatePool onDone={onDone} />
    </Stack>
  )
}

const PRESETS = {
  single: { picks: '4', best: '', uses: '0', drop: '0' },
  majors: { picks: '4', best: '', uses: '0', drop: '0' },
  season: { picks: '1', best: '', uses: '1', drop: '0' },
}

function CreatePool({ onDone }) {
  const [schedule, setSchedule] = useState(null)
  const [name, setName] = useState('')
  const [format, setFormat] = useState('single')
  const [chosen, setChosen] = useState([])
  const [opt, setOpt] = useState(PRESETS.single)
  const act = useAction()
  const { run } = act

  const load = useCallback(async () => setSchedule(unwrap(await supabase.rpc('golf_schedule'))), [])
  useEffect(() => { run(async () => { await load(); await pingGolf(); await load() }, '') }, [run, load])

  const open = (schedule?.events || []).filter((e) => e.status === 'pre' && new Date(e.lock_at) > new Date())
  // formats cover one season: the earliest one that still has what the format needs
  const pickSeason = (rows) => rows.filter((e) => e.season === rows[0]?.season)
  const events = format === 'majors' ? pickSeason(open.filter((e) => e.is_major)) : format === 'season' ? pickSeason(open) : open
  const selected = format === 'majors' ? events.map((e) => e.id) : chosen.filter((id) => events.some((e) => e.id === id))

  const changeFormat = (f) => {
    setFormat(f)
    setOpt(PRESETS[f])
    setChosen(f === 'season' ? pickSeason(open).map((e) => e.id) : [])
  }
  const set = (k) => (v) => setOpt((o) => ({ ...o, [k]: v }))

  const submit = (e) => {
    e.preventDefault()
    act.run(async () => {
      const id = unwrap(await supabase.rpc('golf_create_pool', {
        p_name: name, p_format: format, p_events: selected, p_picks: Number(opt.picks),
        p_count_best: opt.best ? Number(opt.best) : null, p_max_uses: Number(opt.uses || 0), p_drop: Number(opt.drop || 0),
      }))
      await onDone(id)
    }, '')
  }

  return (
    <Card title="Start a golf pool" subtitle="You can change scoring after the pool is created.">
      <form className="space-y-3" onSubmit={submit}>
        <Field label="Pool name"><TextInput required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Format">
          <Select value={format} onChange={(e) => changeFormat(e.target.value)}>
            <option value="single">One tournament</option>
            <option value="majors">The majors</option>
            <option value="season">Season on the PGA schedule</option>
          </Select>
        </Field>
        {schedule?.message && <Notice tone="warn">Golf schedule update failed: {schedule.message}</Notice>}
        {!schedule ? <Spinner label="Loading tournaments" /> : !events.length ? <Empty>No upcoming tournaments yet.</Empty> : format === 'single' ? (
          <Field label="Tournament">
            <Select required value={selected[0] || ''} onChange={(e) => setChosen([e.target.value])}>
              <option value="">Choose one</option>
              {events.map((e) => <option key={e.id} value={e.id}>{shortDate(e.lock_at)}: {e.name}</option>)}
            </Select>
          </Field>
        ) : (
          <div>
            <div className="mb-1 text-sm font-medium">{selected.length} tournaments</div>
            <div className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
              {events.map((e) => (
                <label key={e.id} className="flex items-center gap-2 py-1 text-sm">
                  <input type="checkbox" disabled={format === 'majors'} checked={selected.includes(e.id)}
                    onChange={(ev) => setChosen((c) => (ev.target.checked ? [...c, e.id] : c.filter((x) => x !== e.id)))} />
                  <span className="text-muted">{shortDate(e.lock_at)}</span> {e.name}
                </label>
              ))}
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Golfers per tournament"><NumInput required min="1" max="12" step="1" value={opt.picks} onChange={set('picks')} /></Field>
          <Field label="Best scores that count" hint="Blank counts all"><NumInput min="1" max={opt.picks} step="1" value={opt.best} onChange={set('best')} /></Field>
          {format !== 'single' && <Field label="Uses per golfer" hint="0 is no limit"><NumInput min="0" step="1" value={opt.uses} onChange={set('uses')} /></Field>}
          {format !== 'single' && <Field label="Worst tournaments dropped"><NumInput min="0" step="1" value={opt.drop} onChange={set('drop')} /></Field>}
        </div>
        <ActionStatus error={act.error} />
        <Button type="submit" disabled={act.busy || !selected.length}>Create pool</Button>
      </form>
    </Card>
  )
}
