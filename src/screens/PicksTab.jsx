import { useCallback, useEffect, useState } from 'react'
import { Lock, Plus, X } from 'lucide-react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Notice, Spinner, Stack, TextInput, useAction, useLeague } from '../ui'
import PlayerLink from '../components/PlayerLink'
import StatusPills from '../components/StatusPills'
import WeekStepper from '../components/WeekStepper'
import { expandSlots, fmtPts, kickoffCompact, rowShade, shortName } from '../lib/lineup'

const gameLine = (p) => [p.nfl_team ?? 'FA', p.position, p.opp, p.kickoff_time && kickoffCompact(p.kickoff_time)].filter(Boolean).join(' · ')

/** Start 'em once: fill the starting slots each week. A player can be used in only one week per season. */
export default function PicksTab() {
  const { league, myTeam, guillotine } = useLeague()
  const season = league.current_season
  const [curWeek, setCurWeek] = useState(null)
  const [week, setWeek] = useState(null)
  const [rows, setRows] = useState(null)
  const [used, setUsed] = useState([])
  const [open, setOpen] = useState(null) // { index, slot, player } for the slot being filled
  const [error, setError] = useState('')
  const act = useAction()

  useEffect(() => {
    supabase.rpc('current_nfl_week', { p_season: season }).then(({ data }) => {
      const w = Math.min(Number(data) || 1, 17)
      setCurWeek(w)
      setWeek(w)
    })
  }, [season])

  const load = useCallback(async () => {
    if (!myTeam || week === null) return
    try {
      const [l, u] = await Promise.all([
        supabase.rpc('lineup_view', { p_team: myTeam.id, p_season: season, p_week: week }),
        supabase.from('v_lineup_points').select('week, player_id, full_name, position, points').eq('team_id', myTeam.id).eq('season', season).order('week'),
      ])
      setRows(unwrap(l))
      setUsed(unwrap(u))
      setError('')
    } catch (e) {
      setError(e.message)
      setRows((r) => r ?? [])
    }
  }, [myTeam?.id, season, week])

  useEffect(() => { setRows(null); setOpen(null); load() }, [load])
  useEffect(() => { const iv = setInterval(load, 30000); return () => clearInterval(iv) }, [load])

  if (!myTeam) return <Notice tone="warn">You don’t have a team in this league yet.</Notice>
  if (rows === null || week === null) return <Spinner />

  const out = !!guillotine?.my_cut_week
  const editable = week >= curWeek && !out
  const bySlot = {}
  rows.forEach((r) => { (bySlot[r.slot] ??= []).push(r) })
  const seen = {}
  const layout = expandSlots(league.roster_slots).map((slot) => {
    const i = seen[slot] = (seen[slot] ?? -1) + 1
    return { slot, player: bySlot[slot]?.[i] ?? null }
  })
  const total = rows.reduce((s, r) => s + Number(r.points), 0)
  const filled = layout.filter((x) => x.player).length

  // every change saves right away
  const save = (change, message) => act.run(async () => {
    const assign = Object.fromEntries(rows.map((r) => [r.player_id, r.slot]))
    change(assign)
    unwrap(await supabase.rpc('once_set_lineup', { p_team: myTeam.id, p_season: season, p_week: week, p_assign: assign }))
    setOpen(null)
    await load()
  }, message)

  const choose = (p) => save((a) => {
    if (open.player) delete a[open.player.player_id]
    a[p.id] = open.slot
  }, `${p.full_name} is in for Week ${week}`)
  const remove = (r) => save((a) => { delete a[r.player_id] }, `${r.full_name} removed`)

  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      {out && <Notice tone="error">Your team was cut in Week {guillotine.my_cut_week}, so you can’t make any more picks.</Notice>}
      <Card title="Your picks" subtitle="Use each player once all season. A pick locks at his kickoff, and others can’t see it until then.">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <WeekStepper week={week} curWeek={curWeek} showNow onChange={setWeek} />
          <Badge tone="brand">{fmtPts(total)} pts</Badge>
          <Badge tone={filled < layout.length ? 'gold' : 'alive'}>{filled} of {layout.length} filled</Badge>
        </div>
        <div className="mb-3 empty:hidden"><ActionStatus error={act.error} done={act.done} /></div>
        <ul className="overflow-hidden rounded-lg border border-rule">
          {layout.map(({ slot, player }, index) => {
            const shade = rowShade(player, false)
            return (
              <li key={index} className={`grid grid-cols-[2.75rem_minmax(0,1fr)_auto] items-stretch border-b border-rule last:border-b-0 ${shade.bg}`}>
                <div className="flex items-center justify-center border-r border-rule bg-brand-soft font-display text-sm text-brand-dark">{slot}</div>
                {player ? (
                  <div className="min-w-0 px-2 py-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <PlayerLink id={player.player_id} name={player.full_name} position={player.position} team={player.nfl_team} className="truncate text-sm font-semibold text-ink">{shortName(player.full_name, player.position, player.nfl_team)}</PlayerLink>
                      <StatusPills status={player.injury_status} note={player.injury_note} bye={player.on_bye} className="shrink-0" />
                    </div>
                    <div className="truncate text-xs text-muted">{player.nfl_team ?? 'FA'}–{player.position}</div>
                    <div className="truncate text-xs text-muted">{[player.opp, player.kickoff_time && kickoffCompact(player.kickoff_time)].filter(Boolean).join(' · ')}</div>
                  </div>
                ) : <div className="flex items-center px-3 py-3 text-sm text-muted">Empty</div>}
                <div className="flex items-center gap-1.5 pr-2">
                  {(player?.locked || week < curWeek) && player && <span className="w-12 text-right text-sm font-semibold tabular-nums">{fmtPts(player.points)}</span>}
                  {player?.locked ? <span className="flex w-16 justify-center text-muted" title="Locked"><Lock size={15} aria-label="Locked" /></span>
                    : editable && (
                      <>
                        <Button small variant="secondary" disabled={act.busy} onClick={() => setOpen({ index, slot, player })}>{player ? 'Swap' : <><Plus size={14} className="inline" /> Pick</>}</Button>
                        {player && <button type="button" aria-label={`Remove ${player.full_name}`} disabled={act.busy} onClick={() => remove(player)} className="rounded p-1 text-muted hover:bg-mist hover:text-out"><X size={16} /></button>}
                      </>
                    )}
                </div>
              </li>
            )
          })}
        </ul>
      </Card>

      {open && editable && (
        <Picker key={`${week}-${open.index}`} team={myTeam.id} season={season} week={week} slot={open.slot}
          inLineup={new Set(rows.map((r) => r.player_id))} busy={act.busy} onPick={choose} onClose={() => setOpen(null)} error={act.error} />
      )}

      <Card title="Players you’ve used" subtitle="Includes picks you’ve set for later weeks. Removing one of those before kickoff frees him up.">
        {used.length === 0 ? <Empty>Nobody yet.</Empty> : (
          <ul className="divide-y divide-rule rounded-lg border border-rule">
            {used.map((u) => (
              <li key={`${u.week}-${u.player_id}`} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                <span className="min-w-0 truncate"><span className="mr-2 inline-block w-11 text-xs text-muted">Wk {u.week}</span><span className="font-medium">{u.full_name}</span> <span className="text-xs text-muted">{u.position}</span></span>
                <span className="tabular-nums">{u.week > curWeek ? <Badge tone="gold">Planned</Badge> : fmtPts(u.points)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Stack>
  )
}

function Picker({ team, season, week, slot, inLineup, busy, onPick, onClose, error }) {
  const [q, setQ] = useState('')
  const [list, setList] = useState(null)
  const [count, setCount] = useState(40)
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        setList(unwrap(await supabase.rpc('once_player_pool', { p_team: team, p_season: season, p_week: week, p_q: q.trim() || null, p_slot: slot, p_limit: count })))
        setLoadError('')
      } catch (e) { setLoadError(e.message); setList([]) }
    }, q ? 250 : 0)
    return () => clearTimeout(t)
  }, [team, season, week, slot, q, count])

  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-ink/50 sm:items-center sm:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label={`Pick a ${slot}`} className="flex h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-line bg-paper shadow-xl sm:rounded-2xl">
        <div className="space-y-2 border-b border-line p-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-xl">Week {week}: pick your {slot}</h2>
            <button type="button" aria-label="Close" onClick={onClose} className="rounded p-1 text-muted hover:bg-mist"><X size={20} /></button>
          </div>
          <TextInput placeholder="Search by name" aria-label="Search players" value={q} onChange={(e) => setQ(e.target.value)} />
          <ActionStatus error={error || loadError} />
        </div>
        <div className="overflow-y-auto">
          {list === null ? <Spinner /> : list.length === 0 ? <div className="p-3"><Empty>No players found.</Empty></div> : (
            <ul className="divide-y divide-rule">
              {list.map((p) => {
                const blocked = p.used_week ? `Used Wk ${p.used_week}` : p.no_game ? 'Bye' : p.locked ? 'Locked' : null
                return (
                  <li key={p.id} className={`flex items-center justify-between gap-2 px-3 py-2 ${blocked ? 'opacity-60' : ''}`}>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <PlayerLink id={p.id} name={p.full_name} position={p.position} team={p.nfl_team} className="truncate text-sm font-semibold text-ink" />
                        <StatusPills status={p.injury_status} note={p.injury_note} className="shrink-0" />
                      </div>
                      <div className="truncate text-xs text-muted">{gameLine(p)} · {fmtPts(p.season_points)} season</div>
                    </div>
                    {blocked ? <Badge tone="neutral">{blocked}</Badge>
                      : <Button small disabled={busy} onClick={() => onPick(p)}>{inLineup.has(p.id) ? 'Move here' : 'Pick'}</Button>}
                  </li>
                )
              })}
            </ul>
          )}
          {list?.length >= count && count < 300 && <div className="p-3 text-center"><Button variant="ghost" small onClick={() => setCount((c) => c + 60)}>Show more</Button></div>}
        </div>
      </div>
    </div>
  )
}
