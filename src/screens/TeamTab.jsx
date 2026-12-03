import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Notice, Select, Spinner, Stack, useAction, useLeague } from '../ui'
import { SLOT_LABEL, SLOT_ORDER, STARTER_SLOTS, eligibleSlots, fmtPts, isStarter, kickoffLabel, slotRank } from '../lib/lineup'

export default function TeamTab() {
  const { league, myTeam } = useLeague()
  const season = league.current_season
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
  const overfull = [...STARTER_SLOTS, 'IR'].filter((s) => (counts[s] ?? 0) > Number(slots[s] ?? 0))
  const dirty = (rows ?? []).some((r) => assign[r.player_id] !== r.slot)

  if (!myTeam) return <Notice tone="warn">You don’t have a team in this league yet.</Notice>
  if (rows === null || week === null) return <Spinner />

  const sorted = [...rows].sort((a, b) =>
    slotRank(assign[a.player_id]) - slotRank(assign[b.player_id]) || a.full_name.localeCompare(b.full_name))
  const startersTotal = rows.filter((r) => isStarter(assign[r.player_id])).reduce((s, r) => s + Number(r.points), 0)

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

  const weeks = Array.from({ length: 17 }, (_, i) => i + 1)
  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      <ActionStatus error={act.error} done={act.done} />
      <Card
        title={myTeam.name}
        subtitle={editable
          ? 'Choose a slot for each player, then Save. A player locks when his game kicks off and unlocks Tuesday at 12:00 AM Eastern.'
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
          <div className="mb-3"><Notice tone="warn">Too many players in {overfull.join(', ')}. Your league allows {overfull.map((s) => `${slots[s] ?? 0} at ${s}`).join(', ')}.</Notice></div>
        )}
        {rows.length === 0 ? <Empty>No players on your roster yet.</Empty> : (
          <ul className="divide-y divide-line">
            {sorted.map((r, i) => {
              const slot = assign[r.player_id]
              const prev = i > 0 ? assign[sorted[i - 1].player_id] : null
              return (
                <li key={r.player_id}>
                  {slot !== prev && (
                    <div className="mt-2 pb-1 pt-2 text-xs font-medium uppercase tracking-wide text-muted">
                      {isStarter(slot) ? 'Starters' : SLOT_LABEL[slot]}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-ink">
                        {isStarter(slot) && <span className="mr-2 font-display text-brand-dark">{slot}</span>}{r.full_name}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
                        <span>{r.position} · {r.nfl_team ?? 'FA'}</span>
                        <span>{r.opp ? `${r.opp}${r.kickoff_time ? ` · ${kickoffLabel(r.kickoff_time)}` : ''}` : 'Bye / no game'}</span>
                        {r.locked && <Badge tone="gold">Locked</Badge>}
                        {Number(r.points) !== 0 && <span className="font-medium text-ink">{fmtPts(r.points)} pts</span>}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Select
                        aria-label={`Slot for ${r.full_name}`}
                        value={slot}
                        disabled={!editable || r.locked}
                        onChange={(e) => setAssign((a) => ({ ...a, [r.player_id]: e.target.value }))}
                        className="!w-auto"
                      >
                        {eligibleSlots(r.position).map((s) => <option key={s} value={s}>{s === 'BN' ? 'Bench' : s}</option>)}
                      </Select>
                      {week === curWeek && r.entry_id && (
                        <Button small variant="ghost" disabled={act.busy || r.locked} onClick={() => drop(r)}>Drop</Button>
                      )}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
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
