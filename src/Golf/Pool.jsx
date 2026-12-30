import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Field, Notice, NumInput, Select, Spinner, Stack, Tabs, TextInput, useAction } from '../ui'
import { GROUPS, rules, standings } from './scoring'
import { pingGolf } from './GolfApp'

const when = (s) => new Date(s).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const par = (n) => (n == null ? '' : n === 0 ? 'E' : n > 0 ? `+${n}` : String(n))

export default function Pool({ poolId, userId }) {
  const [pool, setPool] = useState(null)
  const [tab, setTab] = useState('picks')
  const [eventId, setEventId] = useState('')
  const [copied, setCopied] = useState(false)
  const act = useAction()
  const { run } = act

  const load = useCallback(async () => {
    const view = unwrap(await supabase.rpc('golf_pool_view', { p_pool: poolId }))
    setPool(view)
    setEventId((cur) => cur || (view.events.find((e) => e.status !== 'post') ?? view.events.at(-1))?.id || '')
  }, [poolId])

  useEffect(() => {
    run(load, '')
    const tick = async () => { if (!document.hidden) { await pingGolf(); await load().catch(() => {}) } }
    tick()
    const t = setInterval(tick, 120_000)
    return () => clearInterval(t)
  }, [load, run])

  const table = useMemo(() => (pool ? standings(pool) : []), [pool])
  if (!pool) return act.error ? <Notice tone="error">{act.error}</Notice> : <Spinner />
  const event = pool.events.find((e) => e.id === eventId) ?? pool.events[0]

  const tabs = [
    { id: 'picks', label: 'Picks' }, { id: 'standings', label: 'Standings' }, { id: 'scoring', label: 'Scoring' },
    ...(pool.is_organizer ? [{ id: 'stats', label: 'Enter stats' }] : []),
  ]

  return (
    <Stack>
      <Card title={pool.name} subtitle={`${pool.picks_per_event} golfer${pool.picks_per_event > 1 ? 's' : ''} per tournament${pool.count_best ? `, best ${pool.count_best} count` : ''}${pool.max_uses ? `, each golfer ${pool.max_uses === 1 ? 'once' : `up to ${pool.max_uses} times`}` : ''}${pool.drop_worst ? `, worst ${pool.drop_worst} dropped` : ''}`}
        action={<Button variant="secondary" small onClick={() => navigator.clipboard.writeText(pool.invite_code).then(() => setCopied(true))}>{copied ? 'Copied' : `Code ${pool.invite_code}`}</Button>}>
        <Tabs tabs={tabs} value={tab} onChange={setTab} />
      </Card>
      <ActionStatus error={act.error} />

      {tab !== 'scoring' && pool.events.length > 1 && (
        <Select aria-label="Tournament" value={event.id} onChange={(e) => setEventId(e.target.value)}>
          {pool.events.map((e) => <option key={e.id} value={e.id}>{e.name}{e.status === 'in' ? ' (live)' : e.status === 'post' ? ' (final)' : ''}</option>)}
        </Select>
      )}

      {tab === 'picks' && <Picks key={event.id} pool={pool} event={event} userId={userId} table={table} onSaved={load} />}
      {tab === 'standings' && <Standings pool={pool} event={event} table={table} />}
      {tab === 'scoring' && <Scoring pool={pool} onSaved={load} />}
      {tab === 'stats' && <ManualStats key={event.id} pool={pool} event={event} onSaved={load} />}
    </Stack>
  )
}

function Picks({ pool, event, userId, table, onSaved }) {
  const [golfers, setGolfers] = useState(null)
  const [who, setWho] = useState(userId)
  const [search, setSearch] = useState('')
  const act = useAction()
  const { run } = act
  useEffect(() => { run(async () => setGolfers(unwrap(await supabase.rpc('golf_golfers', { p_event: event.id }))), '') }, [event.id, run])

  const mine = table.find((r) => r.user_id === who)?.byEvent[event.id]?.golfers ?? []
  const ids = mine.map((g) => g.player_id)
  const locked = event.locked && !pool.is_organizer
  const full = ids.length >= pool.picks_per_event
  const uses = (id) => pool.picks.filter((p) => p.user_id === who && p.player_id === id && p.event_id !== event.id).length
  const save = (next) => act.run(async () => {
    unwrap(await supabase.rpc('golf_set_picks', { p_pool: pool.id, p_event: event.id, p_players: next, p_user: who }))
    await onSaved()
  }, 'Picks saved')

  const hasField = golfers?.some((g) => g.in_field)
  const matches = (golfers || []).filter((g) => !ids.includes(g.id) && (!hasField || g.in_field) && g.name.toLowerCase().includes(search.trim().toLowerCase()))

  return (
    <Card title={event.name} subtitle={event.locked ? 'Picks are locked' : `Picks lock ${when(event.lock_at)}`}>
      {pool.is_organizer && pool.entries.length > 1 && (
        <Field label="Picks for" className="mb-3">
          <Select value={who} onChange={(e) => setWho(e.target.value)}>
            {pool.entries.map((e) => <option key={e.user_id} value={e.user_id}>{e.name}</option>)}
          </Select>
        </Field>
      )}
      <div className="mb-2 text-sm font-medium">{ids.length} of {pool.picks_per_event} picked</div>
      {mine.map((g) => (
        <div key={g.player_id} className="flex items-center justify-between gap-2 border-b border-line py-2 text-sm">
          <span>{g.name}</span>
          {!locked && <Button variant="ghost" small disabled={act.busy} onClick={() => save(ids.filter((x) => x !== g.player_id))}>Remove</Button>}
        </div>
      ))}
      <ActionStatus error={act.error} done={act.done} />
      {!locked && !full && (
        <div className="mt-3 space-y-2">
          {golfers && !hasField && <Notice tone="warn">The field is not published yet, so this lists all known golfers. Check that your golfer is playing.</Notice>}
          <TextInput aria-label="Search golfers" placeholder="Search golfers" value={search} onChange={(e) => setSearch(e.target.value)} />
          {!golfers ? <Spinner /> : !golfers.length ? <Empty>No golfers loaded yet. Check back in a few minutes.</Empty> : (
            <div className="max-h-72 overflow-y-auto">
              {matches.slice(0, 100).map((g) => {
                const used = pool.max_uses > 0 && uses(g.id) >= pool.max_uses
                return (
                  <div key={g.id} className="flex items-center justify-between gap-2 border-b border-line py-1.5 text-sm">
                    <span className={used ? 'text-muted' : ''}>{g.name}</span>
                    {used ? <Badge>Used</Badge> : <Button variant="secondary" small disabled={act.busy} onClick={() => save([...ids, g.id])}>Pick</Button>}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </Card>
  )
}

function Standings({ pool, event, table }) {
  const [open, setOpen] = useState('')
  const many = pool.events.length > 1
  return (
    <>
      <Card title={many ? 'Overall' : 'Standings'}>
        {table.map((r) => (
          <div key={r.user_id} className="flex justify-between border-b border-line py-2 text-sm">
            <span>{r.rank}. {r.name}</span><strong>{r.total}</strong>
          </div>
        ))}
      </Card>
      <Card title={event.name} subtitle={event.locked ? 'Tap a golfer to see how the points add up' : 'Picks stay hidden until the tournament starts'}>
        {table.map((r) => {
          const e = r.byEvent[event.id]
          return (
            <div key={r.user_id} className="border-b border-line py-2">
              <div className="flex justify-between text-sm font-medium"><span>{r.name}{e.dropped ? ' (dropped)' : ''}</span><span>{e.total}</span></div>
              {e.golfers.map((g) => {
                const k = `${r.user_id}|${g.player_id}`
                return (
                  <div key={k} className={g.counts ? '' : 'opacity-50'}>
                    <button type="button" className="flex w-full justify-between py-1 text-left text-sm" aria-expanded={open === k} onClick={() => setOpen(open === k ? '' : k)}>
                      <span>{g.name} <span className="text-muted">{g.stats.missed_cut ? 'missed cut' : g.stats.withdrew ? 'withdrew' : par(g.to_par)}</span></span>
                      <span>{g.total}</span>
                    </button>
                    {open === k && (
                      <div className="mb-1 rounded-lg bg-mist px-3 py-2 text-xs">
                        {g.lines.length ? g.lines.map((l) => <div key={l.key} className="flex justify-between"><span>{l.label} × {l.qty}</span><span>{l.total}</span></div>) : 'No points yet'}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )
        })}
      </Card>
    </>
  )
}

function Scoring({ pool, onSaved }) {
  const current = rules(pool.scoring)
  const [points, setPoints] = useState(() => Object.fromEntries(current.map((r) => [r.key, String(r.points)])))
  const [custom, setCustom] = useState(pool.scoring.custom || [])
  const [label, setLabel] = useState('')
  const act = useAction()
  const edit = pool.is_organizer

  const save = () => act.run(async () => {
    const next = {}
    for (const g of GROUPS) for (const [key] of g.items) next[key] = Number(points[key]) || 0
    next.custom = custom.map((c) => ({ key: c.key, label: c.label, points: Number(points[c.key]) || 0 }))
    unwrap(await supabase.rpc('golf_set_scoring', { p_pool: pool.id, p_scoring: next }))
    await onSaved()
  }, 'Scoring saved')

  const row = (key, text, remove) => (
    <div key={key} className="flex items-center justify-between gap-3 py-1">
      <span className="text-sm">{text}</span>
      <span className="flex items-center gap-1">
        {remove && edit && <Button variant="ghost" small onClick={remove}>Remove</Button>}
        <NumInput aria-label={`Points for ${text}`} disabled={!edit} value={points[key] ?? '0'} onChange={(v) => setPoints((p) => ({ ...p, [key]: v }))} className="!w-24" />
      </span>
    </div>
  )

  return (
    <Card title="Scoring" subtitle="Changes apply to every tournament in this pool, including finished ones.">
      {GROUPS.map((g) => (
        <div key={g.title} className="mb-4">
          <h3 className="mb-1 font-display text-base font-medium">{g.title}</h3>
          {g.items.map(([key, text]) => row(key, text))}
          {g.manual && custom.map((c) => row(c.key, c.label, () => setCustom((x) => x.filter((y) => y.key !== c.key))))}
        </div>
      ))}
      {edit && (
        <>
          <div className="mb-3 flex gap-2">
            <TextInput aria-label="New item name" placeholder="Add your own item" maxLength={40} value={label} onChange={(e) => setLabel(e.target.value)} />
            <Button variant="secondary" small disabled={!label.trim()} onClick={() => { setCustom((c) => [...c, { key: `custom_${Date.now()}`, label: label.trim(), points: 0 }]); setLabel('') }}>Add</Button>
          </div>
          <ActionStatus error={act.error} done={act.done} />
          <Button onClick={save} disabled={act.busy}>Save scoring</Button>
        </>
      )}
    </Card>
  )
}

function ManualStats({ pool, event, onSaved }) {
  const golfers = [...new Map(pool.picks.filter((p) => p.event_id === event.id).map((p) => [p.player_id, p.name])).entries()]
  const [player, setPlayer] = useState(golfers[0]?.[0] || '')
  const act = useAction()
  const list = rules(pool.scoring)
  const manual = new Set([...GROUPS.find((g) => g.manual).items.map(([k]) => k), ...list.filter((r) => r.custom).map((r) => r.key)])
  const [all, setAll] = useState(false)
  const saved = (stat) => pool.adjustments.find((a) => a.event_id === event.id && a.player_id === player && a.stat === stat)?.qty ?? 0
  const set = (stat, qty) => act.run(async () => {
    unwrap(await supabase.rpc('golf_set_adjustment', { p_pool: pool.id, p_event: event.id, p_player: player, p_stat: stat, p_qty: qty }))
    await onSaved()
  }, '')

  if (!golfers.length) return <Card title="Enter stats"><Empty>Nobody has picked a golfer for this tournament yet.</Empty></Card>
  return (
    <Card title="Enter stats" subtitle="Tournament totals for one golfer. Only picked golfers are listed.">
      <Select aria-label="Golfer" value={player} onChange={(e) => setPlayer(e.target.value)}>
        {golfers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </Select>
      {list.filter((r) => all || manual.has(r.key)).map((r) => (
        <div key={r.key} className="flex items-center justify-between gap-2 border-b border-line py-1.5 text-sm">
          <span>{r.label}</span>
          <span className="flex items-center gap-2">
            <Button variant="secondary" small aria-label={`One fewer ${r.label}`} disabled={act.busy} onClick={() => set(r.key, saved(r.key) - 1)}>−</Button>
            <span className="w-6 text-center">{saved(r.key)}</span>
            <Button variant="secondary" small aria-label={`One more ${r.label}`} disabled={act.busy} onClick={() => set(r.key, saved(r.key) + 1)}>+</Button>
          </span>
        </div>
      ))}
      <ActionStatus error={act.error} />
      <Button variant="ghost" small onClick={() => setAll(!all)}>{all ? 'Show manual items only' : 'Correct an automatic stat'}</Button>
    </Card>
  )
}
