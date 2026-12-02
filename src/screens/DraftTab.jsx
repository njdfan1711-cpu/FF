import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Notice, Select, Spinner, Stack, TextInput, useAction, useLeague } from '../ui'

const POSITIONS = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF']
const POS_TONE = { QB: 'brand', RB: 'alive', WR: 'gold', TE: 'out', K: 'neutral', DEF: 'neutral' }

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
  const [error, setError] = useState('')
  const act = useAction()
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
          .select('id, round, pick_in_round, overall, team_id, player_id, is_keeper, players(full_name, position, nfl_team)')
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
    const iv = setInterval(refreshAll, 8000)
    return () => { clearTimeout(refreshTimer.current); clearInterval(iv); supabase.removeChannel(ch) }
  }, [league.id, season, refreshAll])

  // countdown tick
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 500)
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
    const cell = new Map(list.map((p) => [`${p.round}:${p.team_id}`, p]))
    const rounds = list.length ? Math.max(...list.map((p) => p.round)) : league.draft_rounds
    return { current, done, teamIds, cell, rounds, hasBoard: list.some((p) => p.overall != null) }
  }, [picks, order, teams, league.draft_rounds])

  if (!season || picks === null || state === undefined) return <Spinner />

  const status = state?.status ?? 'not_started'
  const secs = league.draft_pick_seconds
  const cur = derived.current
  const live = status === 'in_progress'
  let remaining = null
  if (secs > 0) {
    if (status === 'paused') remaining = state.paused_remaining ?? secs
    else if (live && state.pick_started_at) remaining = secs - (now - new Date(state.pick_started_at).getTime()) / 1000
  }
  const myTurn = !!(cur && myTeam && cur.team_id === myTeam.id)
  const canPick = live && cur && (myTurn || isCommissioner)
  const queuedIds = new Set(queue.map((x) => x.player_id))

  const rpc = (name, args, msg) => act.run(async () => {
    unwrap(await supabase.rpc(name, { p_league: league.id, p_season: season, ...args }))
    await loadMain()
    await loadAvail()
  }, msg)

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

  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      <ActionStatus error={act.error} done={act.done} />

      <Card
        title="Draft room"
        subtitle={`${season} season · ${derived.rounds} rounds · ${secs > 0 ? `${secs}s pick clock` : 'no pick clock'}`}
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
        ) : status === 'complete' ? (
          <Notice tone="success">The draft is complete.</Notice>
        ) : status === 'not_started' ? (
          <p className="text-sm text-muted">
            The draft has not started.{' '}
            {isCommissioner && derived.current ? `First pick: ${teamName(derived.current.team_id)}.` : ''}
          </p>
        ) : cur ? (
          <div className={`rounded-xl border p-4 ${myTurn ? 'border-brand bg-brand-soft' : 'border-line bg-mist'}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs uppercase tracking-wide text-muted">
                  On the clock · Round {cur.round}, pick {cur.pick_in_round} (#{cur.overall} overall)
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
              <Button small variant="secondary" disabled={act.busy} onClick={() => rpc('pause_draft', {}, 'Draft paused')}>Pause</Button>
            )}
            {status === 'paused' && (
              <Button small disabled={act.busy} onClick={() => rpc('resume_draft', {}, 'Draft resumed')}>Resume</Button>
            )}
            {live && (
              <Button small variant="secondary" disabled={act.busy} onClick={() => rpc('auto_pick_now', {}, 'Auto-pick made')}>
                Auto-pick now
              </Button>
            )}
          </div>
        )}
        {isCommissioner && derived.done.length > 0 && (
          <div className="mt-2">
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
          </div>
        )}
      </Card>

      {derived.hasBoard && (
        <Card title="Draft board" subtitle="Keepers are highlighted. The pick on the clock has a blue border.">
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
                      const tone = p?.is_keeper
                        ? 'border-gold/40 bg-gold-soft'
                        : p?.player_id ? 'border-line bg-paper' : 'border-line bg-mist'
                      return (
                        <td
                          key={id}
                          className={`h-11 rounded-lg border px-1.5 align-top ${tone} ${isCur ? '!border-brand ring-1 ring-brand' : ''}`}
                        >
                          {p?.players ? (
                            <>
                              <div className="line-clamp-1 font-medium text-ink">{p.players.full_name}</div>
                              <div className="text-[10px] text-muted">
                                {p.players.position} · {p.players.nfl_team ?? 'FA'}{p.is_keeper ? ' · K' : ''}
                              </div>
                            </>
                          ) : p?.overall ? (
                            <div className="pt-1 text-[10px] text-muted">#{p.overall}</div>
                          ) : null}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {derived.hasBoard && status !== 'complete' && (
        <Card
          title="Available players"
          subtitle={canPick ? (myTurn ? 'Pick a player for your team.' : 'You are picking for the team on the clock.') : 'Browse and queue players.'}
        >
          <div className="mb-3 flex flex-wrap gap-2">
            <TextInput
              aria-label="Search players"
              placeholder="Search by name"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="!w-auto min-w-0 flex-1"
            />
            <Select aria-label="Position" value={pos} onChange={(e) => setPos(e.target.value)} className="!w-auto">
              <option value="">All positions</option>
              {POSITIONS.map((p) => <option key={p} value={p}>{p}</option>)}
            </Select>
          </div>
          {avail === null ? <Spinner /> : avail.length === 0 ? (
            <Empty>No players found. If this is empty for everyone, load players under Commissioner tools → NFL data.</Empty>
          ) : (
            <ul className="divide-y divide-line">
              {avail.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-ink">{p.full_name}</div>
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
        </Card>
      )}

      {derived.hasBoard && myTeam && status !== 'complete' && (
        <Card
          title="My queue"
          subtitle="If your clock runs out, the first available player here is picked for you."
        >
          {queue.length === 0 ? <Empty>Your queue is empty.</Empty> : (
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
          )}
        </Card>
      )}

      {derived.done.length > 0 && (
        <Card title="Recent picks">
          <ul className="divide-y divide-line">
            {derived.done.slice(0, 10).map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <div className="min-w-0">
                  <span className="mr-2 text-xs text-muted">#{p.overall}</span>
                  <span className="font-medium text-ink">{p.players?.full_name}</span>
                  <span className="ml-2 text-xs text-muted">{p.players?.position} · {p.players?.nfl_team ?? 'FA'}</span>
                </div>
                <span className="shrink-0 truncate text-xs text-muted">{teamName(p.team_id)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Stack>
  )
}
