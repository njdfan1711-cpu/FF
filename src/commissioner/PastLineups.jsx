import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Field, Notice, Select, Spinner, Stack, TextInput, useAction, useLeague } from '../ui'
import { SLOT_ORDER, eligibleSlots, fmtPts, isStarter } from '../lib/lineup'

/** Commissioner: change who started for any team in any week. Scores and standings follow automatically. */
export default function PastLineups() {
  const { league, teams } = useLeague()
  const season = league.current_season
  const irOn = !!league.ir_enabled
  const [teamId, setTeamId] = useState(teams[0]?.id ?? '')
  const [curWeek, setCurWeek] = useState(null)
  const [week, setWeek] = useState(null)
  const [rows, setRows] = useState(null)   // what is saved: [{ player_id, full_name, position, nfl_team, slot, points }]
  const [draft, setDraft] = useState([])   // what you are editing
  const [q, setQ] = useState('')
  const [found, setFound] = useState(null)
  const act = useAction()
  const once = !!league.once_enabled // starting slots only, finished weeks only
  const slotsFor = (position) => eligibleSlots(position, irOn).filter((s) => !once || s !== 'BN')
  const search = useAction()

  useEffect(() => {
    supabase.rpc('current_nfl_week', { p_season: season }).then(({ data }) => {
      const w = Number(data) || 1
      setCurWeek(w)
      setWeek(Math.max(1, w - 1)) // starts on last week
    })
  }, [season])

  const load = useCallback(async () => {
    if (!teamId || week === null) return
    try {
      const data = unwrap(await supabase.rpc('lineup_view', { p_team: teamId, p_season: season, p_week: week }))
      const list = data.map((r) => ({ player_id: r.player_id, full_name: r.full_name, position: r.position, nfl_team: r.nfl_team, slot: r.slot, points: r.points }))
      setRows(list)
      setDraft(list)
    } catch (e) {
      act.setError(e.message)
      setRows([]); setDraft([])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamId, week, season])

  useEffect(() => { setRows(null); setFound(null); load() }, [load])

  if (teams.length === 0) return <Empty>No teams yet.</Empty>
  if (week === null) return <Spinner />

  const slotOf = (id) => draft.find((d) => d.player_id === id)?.slot
  const setSlot = (id, slot) => setDraft((d) => d.map((r) => (r.player_id === id ? { ...r, slot } : r)))
  const remove = (id) => setDraft((d) => d.filter((r) => r.player_id !== id))
  const dirty = rows !== null && (draft.length !== rows.length || draft.some((d) => rows.find((r) => r.player_id === d.player_id)?.slot !== d.slot))
  const sorted = [...draft].sort((a, b) => SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot) || a.full_name.localeCompare(b.full_name))
  const startersTotal = draft.filter((r) => isStarter(r.slot)).reduce((s, r) => s + Number(r.points), 0)

  const find = (e) => {
    e.preventDefault()
    const term = q.trim()
    if (term.length < 2) return
    search.run(async () => {
      setFound(unwrap(await supabase.from('players').select('id, full_name, position, nfl_team')
        .in('position', ['QB', 'RB', 'WR', 'TE', 'K', 'DEF']).ilike('full_name', `%${term}%`).order('full_name').limit(10)))
    }, '')
  }

  const addPlayer = (p) => {
    if (slotOf(p.id)) return
    setDraft((d) => [...d, { player_id: p.id, full_name: p.full_name, position: p.position, nfl_team: p.nfl_team, slot: once ? slotsFor(p.position)[0] : 'BN', points: 0 }])
  }

  const save = () => act.run(async () => {
    const assign = Object.fromEntries(draft.map((r) => [r.player_id, r.slot]))
    const n = unwrap(await supabase.rpc('commissioner_set_week_lineup', { p_team: teamId, p_season: season, p_week: week, p_assign: assign }))
    await load()
    return n
  }, 'Lineup saved. Scores and standings now use it.')

  const weeks = Array.from({ length: 17 }, (_, i) => i + 1).filter((w) => !once || w < curWeek)
  return (
    <Stack>
      <Card
        title="Past lineups"
        subtitle="Change who started for any team in any week, such as last week. Players who were dropped since can be added back. Every change is logged in Activity."
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="Team">
            <Select value={teamId} onChange={(e) => { act.setError(''); act.setDone(''); setTeamId(e.target.value) }}>
              {teams.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.owner?.display_name})</option>)}
            </Select>
          </Field>
          <Field label="Week">
            <Select value={week} onChange={(e) => { act.setError(''); act.setDone(''); setWeek(Number(e.target.value)) }}>
              {weeks.map((w) => <option key={w} value={w}>Week {w}{w === curWeek ? ' (now)' : w === curWeek - 1 ? ' (last week)' : ''}</option>)}
            </Select>
          </Field>
        </div>
        <div className="mt-3"><ActionStatus error={act.error} done={act.done} /></div>

        {rows === null ? <Spinner /> : (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <Badge tone="brand">{fmtPts(startersTotal)} pts from starters</Badge>
              <span className="text-muted">{draft.length} players in this lineup</span>
              {dirty && <Badge tone="gold">Unsaved changes</Badge>}
            </div>
            {draft.length === 0 ? (
              <div className="mt-3"><Empty>No lineup was saved for this team in week {week}. Add players below.</Empty></div>
            ) : (
              <ul className="mt-3 divide-y divide-rule rounded-lg border border-rule">
                {sorted.map((r) => (
                  <li key={r.player_id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-ink">{r.full_name}</div>
                      <div className="text-xs text-muted">{r.position} · {r.nfl_team ?? 'FA'}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="w-14 text-right text-sm font-semibold tabular-nums">{fmtPts(r.points)}</span>
                      <Select aria-label={`Slot for ${r.full_name}`} value={r.slot} onChange={(e) => setSlot(r.player_id, e.target.value)} className="!w-auto">
                        {slotsFor(r.position).map((s) => <option key={s} value={s}>{s === 'BN' ? 'Bench' : s}</option>)}
                      </Select>
                      <Button small variant="ghost" className="!text-out" onClick={() => remove(r.player_id)}>Remove</Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button disabled={act.busy || !dirty} onClick={save}>{act.busy ? 'Saving…' : 'Save lineup'}</Button>
              {dirty && <Button variant="ghost" onClick={() => setDraft(rows)}>Undo changes</Button>}
            </div>
          </>
        )}
      </Card>

      <Card title="Add a player to this lineup" subtitle={once ? 'Search any player, add him, check his slot above and save.' : 'Search any player, add him to the bench, then give him a slot above and save.'}>
        <form onSubmit={find} className="flex gap-2">
          <TextInput placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search players" />
          <Button type="submit" variant="secondary" disabled={search.busy}>Search</Button>
        </form>
        <div className="mt-3"><ActionStatus error={search.error} /></div>
        {found && found.length === 0 && <Notice tone="info">No players found.</Notice>}
        {found && found.length > 0 && (
          <ul className="mt-2 divide-y divide-line">
            {found.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                <span><span className="font-medium">{p.full_name}</span> <span className="text-sm text-muted">{p.position} {p.nfl_team}</span></span>
                <Button small variant="secondary" disabled={!!slotOf(p.id)} onClick={() => addPlayer(p)}>{slotOf(p.id) ? 'In lineup' : 'Add'}</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Stack>
  )
}
