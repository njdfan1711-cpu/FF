import { useCallback, useEffect, useMemo, useState } from 'react'
import { Lock } from 'lucide-react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Notice, Select, Spinner, Stack, useAction, useLeague } from '../ui'
import PlayerLink from '../components/PlayerLink'
import StatusPills from '../components/StatusPills'
import { SLOT_LABEL, STARTER_SLOTS, eligibleSlots, fmtPts, isStarter, kickoffCompact, slotRank } from '../lib/lineup'

export default function TeamTab() {
  const { league, myTeam } = useLeague()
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

  const editable = week !== null && curWeek !== null && week >= curWeek
  const counts = useMemo(() => {
    const c = {}
    Object.values(assign).forEach((s) => { c[s] = (c[s] ?? 0) + 1 })
    return c
  }, [assign])
  const limitFor = (s) => (s === 'IR' && !irOn ? 0 : Number(slots[s] ?? 0))
  const overfull = [...STARTER_SLOTS, 'IR'].filter((s) => (counts[s] ?? 0) > limitFor(s))
  const dirty = (rows ?? []).some((r) => assign[r.player_id] !== r.slot)

  if (!myTeam) return <Notice tone="warn">You don’t have a team in this league yet.</Notice>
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
  // row shading: red when a status pill applies (like Yahoo), amber on a bye, light gray on the bench
  const rowTone = (r, sectionKey) =>
    r.injury_status ? 'border-r-4 border-r-out bg-out-soft/70'
      : r.on_bye ? 'border-r-4 border-r-gold bg-gold-soft/70'
      : sectionKey === 'BN' ? 'bg-mist/60' : 'bg-paper'
  const HEAD = { starters: 'bg-brand-soft text-brand-dark', BN: 'bg-mist text-muted', IR: 'bg-out-soft text-out' }
  const circle = (slot) => (slot === 'BN' ? 'bg-line text-ink' : slot === 'IR' ? 'bg-out text-white' : 'bg-brand text-white')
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
                      <li key={r.player_id} className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 px-2.5 py-2 sm:gap-x-3 sm:px-4 ${rowTone(r, sec.key)}`}>
                        {/* the round slot badge is the slot picker */}
                        <select
                          aria-label={`Slot for ${r.full_name}`}
                          title={frozen ? (r.locked ? 'Locked: his game has started' : 'This week is over') : 'Tap to move this player'}
                          value={slot}
                          disabled={frozen}
                          onChange={(e) => setAssign((a) => ({ ...a, [r.player_id]: e.target.value }))}
                          className={`h-9 w-12 shrink-0 appearance-none rounded-full border-0 px-0 text-center font-display text-[13px] [text-align-last:center] sm:w-14 sm:text-sm ${circle(slot)} ${frozen ? 'opacity-70' : 'cursor-pointer'}`}
                        >
                          {eligibleSlots(r.position, irOn).map((s2) => <option key={s2} value={s2}>{s2}</option>)}
                        </select>
                        <div className="min-w-0">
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
                        <div className="flex min-w-12 flex-col items-end">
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
