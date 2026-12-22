import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { every } from '../lib/refresh'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, GripVertical, Pencil, X } from 'lucide-react'
import { supabase, unwrap } from '../lib/supabase'
import PlayerLink from '../components/PlayerLink'
import AuctionPanel from '../components/AuctionPanel'
import { positionsFor } from '../lib/lineup'
import OfflineDraftEntry from '../components/OfflineDraftEntry'
import { ActionStatus, Badge, Button, Card, Empty, Notice, Select, Spinner, Stack, TextInput, useAction, useLeague } from '../ui'

const POS_TONE = { QB: 'brand', RB: 'alive', WR: 'gold', TE: 'out', K: 'neutral', DEF: 'neutral', DL: 'neutral', LB: 'neutral', DB: 'neutral' }

const LAYOUT_KEY = 'ff-draft-layout-v1'
const SECTION_IDS = ['board', 'myteam', 'available', 'queue', 'recent']

function loadLayout() {
  try {
    const v = JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null')
    const order = Array.isArray(v?.order) ? v.order.filter((id) => SECTION_IDS.includes(id)) : []
    for (const id of SECTION_IDS) if (!order.includes(id)) order.push(id)
    return { order, collapsed: v?.collapsed && typeof v.collapsed === 'object' ? v.collapsed : {} }
  } catch {
    return { order: [...SECTION_IDS], collapsed: {} }
  }
}

/** Commissioner picker for replacing a pick that was made by mistake. */
function PickEditor({ leagueId, season, pick, teamName, busy, onChoose, onClose, positions }) {
  const [q, setQ] = useState('')
  const [pos, setPos] = useState('')
  const [list, setList] = useState(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let alive = true
    const t = setTimeout(async () => {
      try {
        const data = unwrap(await supabase.rpc('available_players', {
          p_league: leagueId, p_season: season, p_q: q.trim() || null, p_pos: pos || null, p_limit: 30,
        }))
        if (alive) { setList(data); setErr('') }
      } catch (e) {
        if (alive) { setErr(e.message); setList([]) }
      }
    }, q ? 250 : 0)
    return () => { alive = false; clearTimeout(t) }
  }, [leagueId, season, q, pos])

  return (
    <div className="rounded-xl border border-brand bg-brand-soft p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="font-display text-lg tracking-wide text-ink">Change pick #{pick.overall}</div>
          <div className="text-sm text-muted">
            {teamName}, round {pick.round}. Currently <span className="font-medium text-ink">{pick.players?.full_name}</span>.
            Choose the correct player below. The team's roster updates automatically.
          </div>
        </div>
        <button type="button" aria-label="Cancel" onClick={onClose} className="rounded p-1 text-muted hover:bg-paper"><X size={18} /></button>
      </div>
      {err && <p className="mt-2 text-sm text-out">{err}</p>}
      <div className="my-3 flex flex-wrap gap-2">
        <TextInput aria-label="Search players" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} className="!w-auto min-w-0 flex-1" />
        <Select aria-label="Position" value={pos} onChange={(e) => setPos(e.target.value)} className="!w-auto">
          <option value="">All positions</option>
          {positions.map((p) => <option key={p} value={p}>{p}</option>)}
        </Select>
      </div>
      {list === null ? <Spinner /> : list.length === 0 ? <Empty>No players found.</Empty> : (
        <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-lg bg-paper px-3">
          {list.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-2 py-2">
              <div className="min-w-0 text-sm">
                <span className="font-medium text-ink">{p.full_name}</span>
                <span className="ml-2 text-xs text-muted">{p.position} · {p.nfl_team ?? 'FA'}</span>
              </div>
              <Button small disabled={busy} onClick={() => onChoose(p)}>Use this player</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const clock = (s) => {
  const t = Math.max(0, Math.floor(s))
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}

export default function DraftTab() {
  const { league, teams, myTeam, isCommissioner } = useLeague()
  const [season, setSeason] = useState(null)
  const [state, setState] = useState(undefined) // undefined = loading, null = no draft row yet
  const [picks, setPicks] = useState(null)
  const [order, setOrder] = useState([])
  const [queue, setQueue] = useState([])
  const [avail, setAvail] = useState(null)
  const [q, setQ] = useState('')
  const [pos, setPos] = useState('')
  const [now, setNow] = useState(Date.now())
  const offsetRef = useRef(0) // how far this device's clock is from the server's (ms)
  const [error, setError] = useState('')
  const act = useAction()
  const mode = league.draft_mode ?? 'live' // live, offline or auction
  const [layout, setLayout] = useState(loadLayout)
  const [dragId, setDragId] = useState(null)
  const [editing, setEditing] = useState(null)
  const [viewTeam, setViewTeam] = useState('')
  useEffect(() => {
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)) } catch { /* private mode: ignore */ }
  }, [layout])
  const refreshTimer = useRef(null)

  // Pick the season that has a draft board: the newest one, else the current season
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const rows = unwrap(await supabase.from('draft_picks').select('season')
          .eq('league_id', league.id).order('season', { ascending: false }).limit(1))
        if (alive) setSeason(rows[0]?.season ?? league.current_season)
      } catch (e) {
        if (alive) { setError(e.message); setSeason(league.current_season) }
      }
    })()
    return () => { alive = false }
  }, [league.id, league.current_season])

  const loadMain = useCallback(async () => {
    if (!season) return
    try {
      const [st, pk, od, qu] = await Promise.all([
        supabase.from('draft_state').select('*').eq('league_id', league.id).eq('season', season).maybeSingle(),
        supabase.from('draft_picks')
          .select('id, round, pick_in_round, overall, team_id, original_team_id, player_id, is_keeper, price, players(full_name, position, nfl_team)')
          .eq('league_id', league.id).eq('season', season).order('round').order('pick_in_round'),
        supabase.from('draft_order').select('team_id, position').eq('league_id', league.id).eq('season', season).order('position'),
        myTeam
          ? supabase.from('draft_queue').select('player_id, position, players(full_name, position, nfl_team)')
              .eq('league_id', league.id).eq('season', season).eq('team_id', myTeam.id).order('position')
          : Promise.resolve({ data: [], error: null }),
      ])
      setState(unwrap(st))
      setPicks(unwrap(pk))
      setOrder(unwrap(od))
      setQueue(unwrap(qu))
      setError('')
    } catch (e) {
      setError(e.message)
      setPicks((p) => p ?? [])
      setState((s) => (s === undefined ? null : s))
    }
  }, [league.id, season, myTeam?.id])

  const loadAvail = useCallback(async () => {
    if (!season) return
    try {
      const data = unwrap(await supabase.rpc('available_players', {
        p_league: league.id, p_season: season, p_q: q.trim() || null, p_pos: pos || null, p_limit: 60,
      }))
      setAvail(data)
    } catch (e) {
      setError(e.message)
      setAvail((a) => a ?? [])
    }
  }, [league.id, season, q, pos])

  useEffect(() => { setState(undefined); setPicks(null); loadMain() }, [loadMain])
  useEffect(() => {
    const t = setTimeout(loadAvail, q ? 250 : 0)
    return () => clearTimeout(t)
  }, [loadAvail, q])

  // Live updates: Realtime on picks + draft state, with an 8 second polling backup
  const refreshAll = useCallback(() => {
    clearTimeout(refreshTimer.current)
    refreshTimer.current = setTimeout(() => { loadMain(); loadAvail() }, 150)
  }, [loadMain, loadAvail])

  useEffect(() => {
    if (!season) return undefined
    const f = `league_id=eq.${league.id}`
    const ch = supabase.channel(`draft-${league.id}-${season}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'draft_picks', filter: f }, refreshAll)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'draft_state', filter: f }, refreshAll)
      .subscribe()
    const stop = every(refreshAll, 4000)
    return () => { clearTimeout(refreshTimer.current); stop(); supabase.removeChannel(ch) }
  }, [league.id, season, refreshAll])

  // Measure this device's clock against the server's, so every screen shows the same countdown
  useEffect(() => {
    let alive = true
    const sync = async () => {
      const t0 = Date.now()
      const { data, error: err } = await supabase.rpc('server_time')
      const t1 = Date.now()
      if (!alive || err || !data) return
      offsetRef.current = new Date(data).getTime() - (t0 + t1) / 2
    }
    sync()
    const stop = every(sync, 30000)
    return () => { alive = false; stop() }
  }, [])

  // countdown tick
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(iv)
  }, [])

  const teamName = useCallback((id) => teams.find((t) => t.id === id)?.name ?? 'Team', [teams])

  const derived = useMemo(() => {
    const list = picks ?? []
    const current = list
      .filter((p) => !p.is_keeper && p.overall != null && !p.player_id)
      .sort((a, b) => a.overall - b.overall)[0] ?? null
    const done = list.filter((p) => p.player_id && !p.is_keeper && p.overall != null)
      .sort((a, b) => b.overall - a.overall)
    const teamIds = order.length ? order.map((o) => o.team_id) : teams.map((t) => t.id)
    const cell = new Map(list.map((p) => [`${p.round}:${p.original_team_id ?? p.team_id}`, p]))
    const rounds = list.length ? Math.max(...list.map((p) => p.round)) : league.draft_rounds
    return { current, done, teamIds, cell, rounds, hasBoard: list.some((p) => p.overall != null) }
  }, [picks, order, teams, league.draft_rounds])

  if (!season || picks === null || state === undefined) return <Spinner />

  const status = state?.status ?? 'not_started'
  const secs = mode === 'live' ? league.draft_pick_seconds : 0
  const cur = derived.current
  const live = status === 'in_progress'
  let remaining = null
  if (secs > 0) {
    if (status === 'paused') remaining = Number(state.paused_remaining ?? secs)
    else if (live && state.pick_started_at) remaining = secs - (now + offsetRef.current - new Date(state.pick_started_at).getTime()) / 1000
  }
  const myTurn = mode === 'live' && !!(cur && myTeam && cur.team_id === myTeam.id)
  const canPick = live && cur && (mode === 'live' ? (myTurn || isCommissioner) : mode === 'offline' ? isCommissioner : false)
  const queuedIds = new Set(queue.map((x) => x.player_id))

  const rpc = (name, args, msg) => act.run(async () => {
    unwrap(await supabase.rpc(name, { p_league: league.id, p_season: season, ...args }))
    await loadMain()
    await loadAvail()
  }, msg)

  const endDraft = () => {
    const made = derived.done.length
    if (!window.confirm(`End the draft and start over? This clears ${made} pick${made === 1 ? '' : 's'} (keepers stay), empties every queue, and puts the draft back to "not started".`)) return
    const typed = window.prompt('Type RESET to confirm.')
    if (typed === null) return
    if (typed.trim().toUpperCase() !== 'RESET') { act.setError('The draft was not reset. You need to type RESET.'); return }
    setEditing(null)
    rpc('reset_draft', {}, 'Draft reset. Press Start draft when you are ready.')
  }

  const draft = (p) => rpc('make_pick', { p_player: p.id }, `${p.full_name} drafted`)

  const addQueue = (p) => act.run(async () => {
    const next = queue.length ? Math.max(...queue.map((x) => x.position)) + 1 : 1
    unwrap(await supabase.from('draft_queue').insert({
      league_id: league.id, season, team_id: myTeam.id, player_id: p.id, position: next,
    }))
    await loadMain()
  }, `${p.full_name} added to your queue`)

  const removeQueue = (id) => act.run(async () => {
    unwrap(await supabase.from('draft_queue').delete()
      .eq('league_id', league.id).eq('season', season).eq('team_id', myTeam.id).eq('player_id', id))
    await loadMain()
  }, 'Removed from your queue')

  const moveQueue = (i, dir) => act.run(async () => {
    const j = i + dir
    if (j < 0 || j >= queue.length) return
    const a = queue[i], b = queue[j]
    const upd = (pid, position) => supabase.from('draft_queue').update({ position })
      .eq('league_id', league.id).eq('season', season).eq('team_id', myTeam.id).eq('player_id', pid)
    unwrap(await upd(a.player_id, b.position))
    unwrap(await upd(b.player_id, a.position))
    await loadMain()
  }, 'Queue updated')

  const statusBadge = {
    not_started: <Badge>Not started</Badge>,
    in_progress: <Badge tone="alive">Live</Badge>,
    paused: <Badge tone="gold">Paused</Badge>,
    complete: <Badge tone="brand">Complete</Badge>,
  }[status]

  const toggle = (id) => setLayout((l) => ({ ...l, collapsed: { ...l.collapsed, [id]: !l.collapsed[id] } }))
  const move = (id, dir) => setLayout((l) => {
    const i = l.order.indexOf(id), j = i + dir
    if (j < 0 || j >= l.order.length) return l
    const order = [...l.order]
    ;[order[i], order[j]] = [order[j], order[i]]
    return { ...l, order }
  })
  const dropOn = (targetId) => {
    if (!dragId || dragId === targetId) { setDragId(null); return }
    setLayout((l) => {
      const order = l.order.filter((x) => x !== dragId)
      order.splice(order.indexOf(targetId) + (l.order.indexOf(dragId) < l.order.indexOf(targetId) ? 1 : 0), 0, dragId)
      return { ...l, order }
    })
    setDragId(null)
  }

  const canEditPick = (p) => isCommissioner && p?.player_id && !p.is_keeper && p.overall != null
  const changePick = (p) => {
    if (!editing) return
    if (!window.confirm(`Change pick #${editing.overall} from ${editing.players?.full_name} to ${p.full_name}?`)) return
    act.run(async () => {
      unwrap(await supabase.rpc('change_pick', {
        p_league: league.id, p_season: season, p_pick: editing.id, p_player: p.id,
      }))
      setEditing(null)
      await loadMain()
      await loadAvail()
    }, `Pick #${editing.overall} changed to ${p.full_name}`)
  }

  const iconBtn = 'rounded p-1 text-muted hover:bg-mist disabled:opacity-30 disabled:hover:bg-transparent'
  const frame = (id, title, subtitle, body) => {
    const closed = !!layout.collapsed[id]
    const idx = layout.order.indexOf(id)
    return (
      <section
        key={id}
        onDragOver={(e) => { if (dragId) e.preventDefault() }}
        onDrop={(e) => { e.preventDefault(); dropOn(id) }}
        className={`rounded-xl border bg-paper p-4 ${dragId && dragId !== id ? 'border-dashed border-brand' : 'border-line'} ${dragId === id ? 'opacity-50' : ''}`}
      >
        <div className="flex items-center gap-1">
          <span
            draggable
            onDragStart={(e) => {
              setDragId(id)
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', id)
              const sec = e.currentTarget.closest('section')
              if (sec) e.dataTransfer.setDragImage(sec, 20, 20)
            }}
            onDragEnd={() => setDragId(null)}
            title="Drag to reorder"
            aria-label={`Drag ${title} to reorder`}
            className="cursor-grab select-none rounded p-1 text-muted hover:bg-mist"
          >
            <GripVertical size={18} />
          </span>
          <button type="button" onClick={() => toggle(id)} aria-expanded={!closed} aria-label={`${closed ? 'Expand' : 'Collapse'} ${title}`} className="flex min-w-0 flex-1 items-center gap-2 text-left">
            {closed ? <ChevronRight size={18} className="shrink-0 text-muted" /> : <ChevronDown size={18} className="shrink-0 text-muted" />}
            <span className="min-w-0">
              <span className="block font-display text-lg tracking-wide text-ink">{title}</span>
              {!closed && subtitle && <span className="block text-xs text-muted">{subtitle}</span>}
            </span>
          </button>
          <button type="button" aria-label={`Move ${title} up`} title="Move up" disabled={idx === 0} onClick={() => move(id, -1)} className={iconBtn}><ArrowUp size={16} /></button>
          <button type="button" aria-label={`Move ${title} down`} title="Move down" disabled={idx === layout.order.length - 1} onClick={() => move(id, 1)} className={iconBtn}><ArrowDown size={16} /></button>
        </div>
        {!closed && <div className="mt-3">{body}</div>}
      </section>
    )
  }

  const boardBody = (
    <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <table className="w-full min-w-max border-separate border-spacing-1 text-xs">
        <thead>
          <tr>
            <th className="w-8 text-left font-medium text-muted">Rd</th>
            {derived.teamIds.map((id) => (
              <th key={id} className={`min-w-28 px-1 text-left font-medium ${id === myTeam?.id ? 'text-brand-dark' : 'text-muted'}`}>
                <span className="line-clamp-1">{teamName(id)}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: derived.rounds }, (_, i) => i + 1).map((r) => (
            <tr key={r}>
              <td className="font-medium text-muted">{r}</td>
              {derived.teamIds.map((id) => {
                const p = derived.cell.get(`${r}:${id}`)
                const isCur = p && cur && p.id === cur.id
                const editable = canEditPick(p)
                const tone = p?.is_keeper
                  ? 'border-gold/40 bg-gold-soft'
                  : p?.player_id ? 'border-line bg-paper' : 'border-line bg-mist'
                return (
                  <td
                    key={id}
                    onClick={editable ? () => setEditing(p) : undefined}
                    title={editable ? 'Click to change this pick' : undefined}
                    className={`h-11 rounded-lg border px-1.5 align-top ${tone} ${isCur ? '!border-brand ring-1 ring-brand' : ''} ${editable ? 'cursor-pointer hover:border-brand' : ''}`}
                  >
                    {p?.players ? (
                      <>
                        <div className="line-clamp-1 font-medium text-ink">{p.players.full_name}</div>
                        <div className="text-[10px] text-muted">
                          {p.players.position} · {p.players.nfl_team ?? 'FA'}{p.is_keeper ? ' · K' : ''}{p.price != null ? ` · $${p.price}` : ''}
                        </div>
                      </>
                    ) : p?.overall ? (
                      <div className="pt-1 text-[10px] text-muted">#{p.overall}</div>
                    ) : null}
                    {p && p.original_team_id && p.original_team_id !== p.team_id && (
                      <div className="text-[10px] font-medium text-brand-dark">→ {teamName(p.team_id)}</div>
                    )}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  const availBody = (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <TextInput aria-label="Search players" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} className="!w-auto min-w-0 flex-1" />
        <Select aria-label="Position" value={pos} onChange={(e) => setPos(e.target.value)} className="!w-auto">
          <option value="">All positions</option>
          {positionsFor(league).map((p) => <option key={p} value={p}>{p}</option>)}
        </Select>
      </div>
      {avail === null ? <Spinner /> : avail.length === 0 ? (
        <Empty>No players found. If this is empty for everyone, load players under Commissioner tools → NFL data.</Empty>
      ) : (
        <ul className="divide-y divide-line">
          {avail.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-ink"><PlayerLink id={p.id} name={p.full_name} position={p.position} team={p.nfl_team} /></div>
                <div className="mt-0.5 flex items-center gap-2 text-xs text-muted">
                  <Badge tone={POS_TONE[p.position]}>{p.position}</Badge>
                  <span>{p.nfl_team ?? 'FA'}</span>
                  {p.adp != null && <span>ADP {Number(p.adp).toFixed(1)}</span>}
                </div>
              </div>
              <div className="flex shrink-0 gap-1.5">
                {myTeam && (
                  <Button small variant="secondary" disabled={act.busy || queuedIds.has(p.id)} onClick={() => addQueue(p)}>
                    {queuedIds.has(p.id) ? 'Queued' : 'Queue'}
                  </Button>
                )}
                <Button small disabled={act.busy || !canPick} onClick={() => draft(p)}>Draft</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  )

  const queueBody = queue.length === 0 ? <Empty>Your queue is empty.</Empty> : (
    <ol className="divide-y divide-line">
      {queue.map((x, i) => (
        <li key={x.player_id} className="flex items-center justify-between gap-2 py-2">
          <div className="min-w-0 text-sm">
            <span className="mr-2 text-muted">{i + 1}.</span>
            <span className="font-medium text-ink">{x.players?.full_name}</span>
            <span className="ml-2 text-xs text-muted">{x.players?.position} · {x.players?.nfl_team ?? 'FA'}</span>
          </div>
          <div className="flex shrink-0 gap-1">
            <Button small variant="ghost" aria-label="Move up" disabled={act.busy || i === 0} onClick={() => moveQueue(i, -1)}>↑</Button>
            <Button small variant="ghost" aria-label="Move down" disabled={act.busy || i === queue.length - 1} onClick={() => moveQueue(i, 1)}>↓</Button>
            <Button small variant="ghost" disabled={act.busy} onClick={() => removeQueue(x.player_id)}>Remove</Button>
          </div>
        </li>
      ))}
    </ol>
  )

  const recentBody = (
    <ul className="divide-y divide-line">
      {derived.done.slice(0, 10).map((p) => (
        <li key={p.id} className="flex items-center justify-between gap-2 py-2 text-sm">
          <div className="min-w-0">
            <span className="mr-2 text-xs text-muted">#{p.overall}</span>
            <span className="font-medium text-ink">{p.players?.full_name}</span>
            <span className="ml-2 text-xs text-muted">{p.players?.position} · {p.players?.nfl_team ?? 'FA'}{p.price != null ? ` · $${p.price}` : ''}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="truncate text-xs text-muted">{teamName(p.team_id)}</span>
            {canEditPick(p) && (
              <button type="button" aria-label={`Change pick #${p.overall}`} title="Change this pick" onClick={() => setEditing(p)} className={iconBtn}>
                <Pencil size={14} />
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
  )

  const teamView = viewTeam || myTeam?.id || teams[0]?.id
  const myPicks = (picks ?? [])
    .filter((p) => p.team_id === teamView && p.player_id && p.players)
    .sort((a, b) => a.round - b.round || a.pick_in_round - b.pick_in_round)
  const posCount = Object.fromEntries(positionsFor(league).map((x) => [x, myPicks.filter((p) => p.players.position === x).length]))
  const slotsCfg = league.roster_slots ?? {}
  const myTeamBody = (
    <>
      {teams.length > 1 && (
        <Select aria-label="Team" value={teamView} onChange={(e) => setViewTeam(e.target.value)} className="mb-3 !w-auto">
          {teams.map((t) => <option key={t.id} value={t.id}>{t.name}{t.id === myTeam?.id ? ' (you)' : ''}</option>)}
        </Select>
      )}
      <div className="mb-3 flex flex-wrap gap-2" aria-label="Players by position">
        {positionsFor(league).map((x) => (
          <span key={x} title={Number(slotsCfg[x]) ? `${slotsCfg[x]} starting spot${Number(slotsCfg[x]) === 1 ? '' : 's'}` : undefined}
            className={`rounded-full border px-3 py-1 text-sm ${posCount[x] ? 'border-brand bg-brand-soft font-medium text-brand-dark' : 'border-line text-muted'}`}>
            {x}: <span className="tabular-nums">{posCount[x]}</span>
          </span>
        ))}
        <span className="rounded-full border border-line px-3 py-1 text-sm text-muted">Total: <span className="tabular-nums">{myPicks.length}</span>/{derived.rounds}</span>
      </div>
      {myPicks.length === 0 ? <Empty>No players yet. Draft or keep a player and he shows up here.</Empty> : (
        <ul className="divide-y divide-line">
          {positionsFor(league).filter((x) => posCount[x] > 0).flatMap((x) => [
            <li key={`h-${x}`} className="pb-1 pt-3 text-xs font-medium uppercase tracking-wide text-muted">{x}</li>,
            ...myPicks.filter((p) => p.players.position === x).map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span className="min-w-0 truncate font-medium text-ink">
                  <PlayerLink id={p.player_id} name={p.players.full_name} position={p.players.position} team={p.players.nfl_team} />
                  <span className="ml-2 text-xs font-normal text-muted">{p.players.nfl_team ?? 'FA'}</span>
                </span>
                <span className="shrink-0 text-xs text-muted">
                  {p.is_keeper ? <Badge tone="gold">Keeper · Rd {p.round}</Badge> : <>{p.price != null ? `$${p.price}` : `Rd ${p.round}${p.overall ? ` · #${p.overall}` : ''}`}</>}
                </span>
              </li>
            )),
          ])}
        </ul>
      )}
    </>
  )

  const sections = {
    board: derived.hasBoard && frame('board', 'Draft board',
      `Keepers are highlighted. The pick on the clock has a blue border.${isCommissioner ? ' Click a made pick to change it.' : ''}`, boardBody),
    myteam: derived.hasBoard && frame('myteam', 'My team', 'Picks so far, by position. Keepers are included.', myTeamBody),
    available: derived.hasBoard && mode !== 'auction' && status !== 'complete' && !(mode === 'offline' && !isCommissioner) && frame('available', 'Available players',
      canPick ? (myTurn ? 'Pick a player for your team.' : 'You are picking for the team on the clock.') : 'Browse and queue players.', availBody),
    queue: derived.hasBoard && mode === 'live' && myTeam && status !== 'complete' && frame('queue', 'My queue',
      'If your clock runs out, the first available player here is picked for you.', queueBody),
    recent: derived.done.length > 0 && frame('recent', 'Recent picks', null, recentBody),
  }

  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      <ActionStatus error={act.error} done={act.done} />

      <Card
        title="Draft room"
        subtitle={`${season} season · ${derived.rounds} ${mode === 'auction' ? 'roster spots' : 'rounds'} · ${mode === 'auction' ? `$${league.auction_budget} budgets` : mode === 'offline' ? 'offline draft' : secs > 0 ? `${secs}s pick clock` : 'no pick clock'}`}
        action={
          <div className="flex items-center gap-2">
            {statusBadge}
            <Select
              aria-label="Draft season"
              value={season}
              onChange={(e) => setSeason(Number(e.target.value))}
              className="!w-auto"
            >
              <option value={league.current_season}>{league.current_season}</option>
              <option value={league.current_season + 1}>{league.current_season + 1}</option>
            </Select>
          </div>
        }
      >
        {!derived.hasBoard ? (
          <Empty>
            {isCommissioner
              ? 'No draft board yet. Set the draft order and build the board under Commissioner tools → Draft order.'
              : 'The commissioner has not built the draft board yet.'}
          </Empty>
        ) : status === 'complete' && mode !== 'auction' ? (
          <Notice tone="success">The draft is complete.</Notice>
        ) : status === 'not_started' ? (
          <p className="text-sm text-muted">
            The draft has not started.{' '}
            {isCommissioner && derived.current ? `First pick: ${teamName(derived.current.team_id)}.` : ''}
          </p>
        ) : mode === 'auction' ? (
          <AuctionPanel season={season} status={status} getNow={() => Date.now() + offsetRef.current} onChange={() => { loadMain(); loadAvail() }} />
        ) : cur ? (
          <div className={`rounded-xl border p-4 ${myTurn ? 'border-brand bg-brand-soft' : 'border-line bg-mist'}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs uppercase tracking-wide text-muted">
                  {mode === 'offline' ? 'Next pick' : 'On the clock'} · Round {cur.round}, pick {cur.pick_in_round} (#{cur.overall} overall)
                </div>
                <div className="font-display text-2xl tracking-wide text-ink">{teamName(cur.team_id)}</div>
                {myTurn && <div className="text-sm font-medium text-brand-dark">It is your pick.</div>}
              </div>
              {remaining !== null && (
                <div
                  className={`font-display text-4xl tabular-nums ${remaining <= 10 ? 'text-out' : 'text-ink'}`}
                  aria-label="Time left"
                >
                  {clock(remaining)}
                </div>
              )}
            </div>
          </div>
        ) : null}

        {isCommissioner && derived.hasBoard && status !== 'complete' && (
          <div className="mt-3 flex flex-wrap gap-2">
            {(status === 'not_started') && (
              <Button small disabled={act.busy} onClick={() => rpc('start_draft', {}, 'Draft started')}>Start draft</Button>
            )}
            {status === 'in_progress' && (
              <Button small variant="secondary" disabled={act.busy} onClick={() => rpc(mode === 'auction' ? 'auction_pause' : 'pause_draft', {}, 'Draft paused')}>Pause</Button>
            )}
            {status === 'paused' && (
              <Button small disabled={act.busy} onClick={() => rpc(mode === 'auction' ? 'auction_resume' : 'resume_draft', {}, 'Draft resumed')}>Resume</Button>
            )}
            {live && mode === 'live' && (
              <Button small variant="secondary" disabled={act.busy} onClick={() => rpc('auto_pick_now', {}, 'Auto-pick made')}>
                Auto-pick now
              </Button>
            )}
          </div>
        )}
        {isCommissioner && derived.hasBoard && (derived.done.length > 0 || status !== 'not_started') && (
          <div className="mt-2 flex flex-wrap gap-2">
            {derived.done.length > 0 && (
              <Button
                small
                variant="ghost"
                disabled={act.busy}
                onClick={() => {
                  if (window.confirm('Undo the most recent pick?')) rpc('undo_last_pick', {}, 'Last pick undone')
                }}
              >
                Undo last pick
              </Button>
            )}
            <Button small variant="ghost" className="!text-out" disabled={act.busy} onClick={endDraft}>
              End and reset draft
            </Button>
          </div>
        )}
      </Card>

      {mode === 'offline' && isCommissioner && derived.hasBoard && status !== 'complete' && status !== 'paused' && (
        <OfflineDraftEntry season={season} nextPick={derived.current} onDone={async () => { await loadMain(); await loadAvail() }} />
      )}
      {mode === 'offline' && !isCommissioner && derived.hasBoard && status !== 'complete' && (
        <Notice tone="info">This draft is held offline. The commissioner enters each pick, and the board updates here.</Notice>
      )}

      {editing && canEditPick(editing) && (
        <PickEditor
          leagueId={league.id}
          season={season}
          pick={editing}
          teamName={teamName(editing.team_id)}
          busy={act.busy}
          onChoose={changePick}
          positions={positionsFor(league)}
          onClose={() => setEditing(null)}
        />
      )}

      {layout.order.map((id) => sections[id] || null)}
    </Stack>
  )
}
