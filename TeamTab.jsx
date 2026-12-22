import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { every } from '../lib/refresh'
import { Lock } from 'lucide-react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Notice, Select, Spinner, Stack, useAction, useLeague } from '../ui'
import PlayerLink from '../components/PlayerLink'
import StatusPills from '../components/StatusPills'
import { SLOT_LABEL, STARTER_SLOTS, eligibleSlots, fmtPts, isStarter, kickoffCompact, rowShade, slotRank } from '../lib/lineup'

export default function TeamTab() {
  const { league, myTeam, guillotine } = useLeague()
  const season = league.current_season
  const irOn = !!league.ir_enabled
  const [curWeek, setCurWeek] = useState(null)
  const [week, setWeek] = useState(null)
  const [rows, setRows] = useState(null)
  const [assign, setAssign] = useState({})
  const [error, setError] = useState('')
  const act = useAction()
  const slots = league.roster_slots ?? {}

  useEffect(() => {
    supabase.rpc('current_nfl_week', { p_season: season }).then(({ data }) => {
      const w = Number(data) || 1
      setCurWeek(w)
      setWeek(w)
    })
  }, [season])

  const load = useCallback(async () => {
    if (!myTeam || week === null || curWeek === null) return
    try {
      if (week >= curWeek) await supabase.rpc('ensure_lineup', { p_team: myTeam.id, p_season: season, p_week: week })
      const data = unwrap(await supabase.rpc('lineup_view', { p_team: myTeam.id, p_season: season, p_week: week }))
      setRows(data)
      setAssign(Object.fromEntries(data.map((r) => [r.player_id, r.slot])))
      setError('')
    } catch (e) {
      setError(e.message)
      setRows((r) => r ?? [])
    }
  }, [myTeam?.id, season, week, curWeek])

  useEffect(() => { setRows(null); load() }, [load])

  // While one of my players' games is on, refresh the points every 30 seconds. This only updates the numbers:
  // lineup changes that have not been saved yet are left alone.
  const dirtyRef = useRef(false)
  const refreshPoints = useCallback(async () => {
    if (!myTeam || week === null || curWeek === null || week !== curWeek) return
    try {
      const data = unwrap(await supabase.rpc('lineup_view', { p_team: myTeam.id, p_season: season, p_week: week }))
      setRows(data)
      if (!dirtyRef.current) setAssign(Object.fromEntries(data.map((r) => [r.player_id, r.slot])))
    } catch { /* keep what is on screen */ }
  }, [myTeam?.id, season, week, curWeek])
  const gamesOn = (rows ?? []).some((r) => r.game_status === 'in' || (r.game_status === 'pre' && r.kickoff_time && Date.parse(r.kickoff_time) <= Date.now() + 60000))
  useEffect(() => (gamesOn ? every(refreshPoints, 30000) : undefined), [gamesOn, refreshPoints])

  const editable = week !== null && curWeek !== null && week >= curWeek
  const counts = useMemo(() => {
    const c = {}
    Object.values(assign).forEach((s) => { c[s] = (c[s] ?? 0) + 1 })
    return c
  }, [assign])
  const limitFor = (s) => (s === 'IR' && !irOn ? 0 : Number(slots[s] ?? 0))
  const overfull = [...STARTER_SLOTS, 'IR'].filter((s) => (counts[s] ?? 0) > limitFor(s))
  const dirty = (rows ?? []).some((r) => assign[r.player_id] !== r.slot)
  dirtyRef.current = dirty

  if (!myTeam) return <Notice tone="warn">You don’t have a team in this league yet.</Notice>
  if (guillotine?.my_cut_week) {
    return <Notice tone="error">Your team was cut from the guillotine league in Week {guillotine.my_cut_week}. Your players were released to the free-agent pool, so there is no lineup to set. You can still follow the league on the Guillotine tab.</Notice>
  }
  if (rows === null || week === null) return <Spinner />

  const sorted = [...rows].sort((a, b) =>
    slotRank(assign[a.player_id]) - slotRank(assign[b.player_id]) || a.full_name.localeCompare(b.full_name))
  const startersTotal = rows.filter((r) => isStarter(assign[r.player_id])).reduce((s, r) => s + Number(r.points), 0)

  // Starters, then Bench, then IR, each in its own block
  const sections = []
  for (const r of sorted) {
    const slot = assign[r.player_id]
    const key = isStarter(slot) ? 'starters' : slot
    let sec = sections[sections.length - 1]
    if (!sec || sec.key !== key) { sec = { key, label: key === 'starters' ? 'Starters' : SLOT_LABEL[slot], rows: [] }; sections.push(sec) }
    sec.rows.push(r)
  }

  const save = () => act.run(async () => {
    unwrap(await supabase.rpc('set_lineup', { p_team: myTeam.id, p_season: season, p_week: week, p_assign: assign }))
    await load()
  }, 'Lineup saved')

  const drop = (r) => {
    if (!window.confirm(`Drop ${r.full_name}? He becomes a free agent and this counts as a move.`)) return
    act.run(async () => {
      unwrap(await supabase.rpc('drop_my_player', { p_entry: r.entry_id }))
      await load()
    }, `${r.full_name} dropped`)
  }

  const gameText = (r) => {
    if (r.on_bye) return 'Bye week'
    if (!r.opp) return 'No game'
    if (r.game_status === 'post') return `Final ${r.opp}`
    if (r.game_status === 'in') return `Live ${r.opp}`
    return `${r.kickoff_time ? `${kickoffCompact(r.kickoff_time)} ` : ''}${r.opp}`
  }
  // row shading (see rowShade): red = bye, yellow = injury designation, none = IR, gray = bench
  const EDGE = { out: 'border-r-4 border-r-out', gold: 'border-r-4 border-r-gold' }
  const rowTone = (r, sectionKey) => { const sh = rowShade(r, sectionKey === 'BN'); return `${sh.bg} ${sh.edge ? EDGE[sh.edge] : ''}` }
  const HEAD = { starters: 'bg-brand-soft text-brand-dark', BN: 'bg-slate-200 text-slate-600', IR: 'bg-out-soft text-out' }
  // the slot cell: light-blue rectangle with dark-blue text (same as the Matchup tab); gray on the bench
  const slotCell = (slot) => (slot === 'BN' ? 'bg-slate-200 text-slate-600' : slot === 'IR' ? 'bg-out-soft text-out' : 'bg-brand-soft text-brand-dark')
  const showPts = (r) => r.game_status === 'in' || r.game_status === 'post' || Number(r.points) !== 0

  const weeks = Array.from({ length: 17 }, (_, i) => i + 1)
  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      <ActionStatus error={act.error} done={act.done} />
      <Card
        title={myTeam.name}
        subtitle={editable
          ? 'Tap a slot badge to move a player, then Save. Players lock at kickoff and unlock Tuesday 12:00 AM ET.'
          : 'This week is over, so the lineup can’t be changed.'}
        action={
          <Select aria-label="Week" value={week} onChange={(e) => setWeek(Number(e.target.value))} className="!w-auto">
            {weeks.map((w) => <option key={w} value={w}>Week {w}{w === curWeek ? ' (now)' : ''}</option>)}
          </Select>
        }
      >
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <Badge tone="brand">{fmtPts(startersTotal)} pts from starters</Badge>
          <span className="text-muted">{rows.length} players on the roster</span>
        </div>
        {overfull.length > 0 && (
          <div className="mb-3"><Notice tone="warn">Too many players in {overfull.join(', ')}. Your league allows {overfull.map((s) => `${limitFor(s)} at ${s}`).join(', ')}.</Notice></div>
        )}
        {rows.length === 0 ? <Empty>No players on your roster yet.</Empty> : (
          <div className="overflow-hidden rounded-lg border border-rule">
            {sections.map((sec) => (
              <div key={sec.key} className="[&:not(:first-child)]:border-t [&:not(:first-child)]:border-rule">
                <div className={`border-b border-rule px-3 py-1.5 text-xs font-semibold uppercase tracking-wide ${HEAD[sec.key] ?? HEAD.BN}`}>{sec.label}</div>
                <ul className="divide-y divide-rule">
                  {sec.rows.map((r) => {
                    const slot = assign[r.player_id]
                    const frozen = !editable || r.locked
                    return (
                      <li key={r.player_id} className={`grid grid-cols-[3rem_minmax(0,1fr)_auto] items-stretch sm:grid-cols-[3.5rem_minmax(0,1fr)_auto] ${rowTone(r, sec.key)}`}>
                        {/* the slot cell is the slot picker: the visible label sits under an invisible, full-size select */}
                        <div className={`relative flex items-center justify-center border-r border-rule font-display text-[13px] sm:text-sm ${slotCell(slot)} ${frozen ? 'opacity-70' : ''}`}>
                          <span aria-hidden="true">{slot}</span>
                          <select
                            aria-label={`Slot for ${r.full_name}`}
                            title={frozen ? (r.locked ? 'Locked: his game has started' : 'This week is over') : 'Tap to move this player'}
                            value={slot}
                            disabled={frozen}
                            onChange={(e) => setAssign((a) => ({ ...a, [r.player_id]: e.target.value }))}
                            className={`absolute inset-0 h-full w-full appearance-none opacity-0 ${frozen ? '' : 'cursor-pointer'}`}
                          >
                            {eligibleSlots(r.position, irOn).map((s2) => <option key={s2} value={s2}>{s2}</option>)}
                          </select>
                        </div>
                        <div className="min-w-0 self-center py-2 pl-2.5 pr-1 sm:pl-3">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="min-w-0 text-sm font-semibold text-ink">
                              <PlayerLink id={r.player_id} name={r.full_name} position={r.position} team={r.nfl_team} className="block max-w-full truncate" />
                            </span>
                            <StatusPills status={r.injury_status} note={r.injury_note} bye={r.on_bye} className="shrink-0" />
                            {r.locked && <Lock size={12} className="shrink-0 text-gold" aria-label="Locked" />}
                          </div>
                          <div className="truncate text-xs text-muted">
                            {r.nfl_team ?? 'FA'} – {r.position} · {gameText(r)}
                          </div>
                        </div>
                        <div className="flex min-w-12 flex-col items-end self-center px-2.5 py-2 sm:px-4">
                          <span className="text-sm font-semibold tabular-nums text-ink">{showPts(r) ? fmtPts(r.points) : '—'}</span>
                          {week === curWeek && r.entry_id && !r.locked && (
                            <button type="button" disabled={act.busy} onClick={() => drop(r)} className="text-xs font-medium text-brand hover:underline disabled:opacity-50">Drop</button>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
        {editable && (
          <div className="mt-4 flex gap-2">
            <Button disabled={act.busy || !dirty || overfull.length > 0} onClick={save}>Save lineup</Button>
            {dirty && <Button variant="ghost" onClick={() => setAssign(Object.fromEntries(rows.map((r) => [r.player_id, r.slot])))}>Undo changes</Button>}
          </div>
        )}
      </Card>
    </Stack>
  )
}
