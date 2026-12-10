import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, Notice, NumInput, Select, Stack, Toggle, useAction, useLeague } from '../ui'
import { toNum } from '../lib/rules'

const FIELDS = [
  ['dynasty_cap', 'Salary cap', 1, 100000],
  ['dynasty_max_years', 'Longest contract (seasons)', 1, 6],
  ['dynasty_dead_pct', 'Dead money %', 0, 100],
  ['dynasty_raise_pct', 'Extension raise %', 0, 200],
  ['dynasty_offseason_rounds', 'Offseason draft rounds', 1, 30],
]

export default function DynastySettings() {
  const { league, reload } = useLeague()
  const [form, setForm] = useState(() => Object.fromEntries(FIELDS.map(([k]) => [k, String(league[k] ?? '')])))
  const act = useAction()

  if (league.dynasty_enabled === undefined) return <Notice tone="warn">Run database file 24 in Supabase first, then reload.</Notice>
  const on = league.dynasty_enabled

  const update = (patch, message) => act.run(async () => {
    unwrap(await supabase.from('leagues').update(patch).eq('id', league.id))
    await reload()
  }, message)

  const toggle = (v) => {
    const msg = v
      ? 'Turn on Dynasty? Everyone already on a roster gets a 1-season contract priced by draft round.'
      : 'Turn off Dynasty? All contracts and dead money are deleted.'
    if (window.confirm(msg)) update({ dynasty_enabled: v }, 'Saved')
  }

  const save = () => {
    const patch = {}
    for (const [k, label, min, max] of FIELDS) {
      const n = toNum(form[k])
      if (!Number.isInteger(n) || n < min || n > max) { act.setError(`${label} must be ${min} to ${max}.`); return }
      patch[k] = n
    }
    update(patch, 'Settings saved')
  }

  const nextSeason = () => {
    if (!window.confirm(`Start the ${league.current_season + 1} season? Expiring players without an extension return to the pool. This can’t be undone.`)) return
    act.run(async () => {
      unwrap(await supabase.rpc('dynasty_next_season', { p_league: league.id }))
      await reload()
    }, 'New season started')
  }

  if (league.once_enabled || league.guillotine_enabled) {
    return <Notice tone="info">Dynasty can’t be combined with Start ’em once or guillotine.</Notice>
  }

  return (
    <Stack>
      <Card title="Dynasty mode" subtitle="Players stay from season to season on salary contracts under a cap. Replaces keepers.">
        <div className="space-y-4">
          <Toggle checked={on} onChange={toggle} disabled={act.busy} label="Run this league as a dynasty league" hint="Off by default." />
          <ActionStatus error={act.error} done={act.done} />
          <div className="grid grid-cols-2 gap-3">
            {FIELDS.map(([k, label]) => (
              <Field key={k} label={label}><NumInput step="1" value={form[k]} onChange={(v) => setForm((f) => ({ ...f, [k]: v }))} /></Field>
            ))}
          </div>
          <Button onClick={save} disabled={act.busy}>Save settings</Button>
        </div>
      </Card>

      {on && (
        <>
          <Card title="Offseason" subtitle="After Week 17: set next season’s draft order (Playoffs tab), open extensions, close them, start the next season, then build the draft board.">
            <div className="space-y-3">
              <Toggle checked={league.dynasty_extensions_open} disabled={act.busy} label="Extension window open"
                onChange={(v) => update({ dynasty_extensions_open: v }, v ? 'Window opened' : 'Window closed')} />
              <Button variant="secondary" onClick={nextSeason} disabled={act.busy}>Start the {league.current_season + 1} season</Button>
            </div>
          </Card>
          <ContractEditor />
        </>
      )}
    </Stack>
  )
}

function ContractEditor() {
  const { league, teams } = useLeague()
  const [teamId, setTeamId] = useState(teams[0]?.id)
  const [rows, setRows] = useState([])
  const [dead, setDead] = useState([])
  const [pid, setPid] = useState('')
  const [salary, setSalary] = useState('')
  const [years, setYears] = useState('')
  const act = useAction()

  const load = useCallback(async () => {
    const [r, d] = await Promise.all([
      supabase.rpc('dynasty_roster', { p_team: teamId }),
      supabase.from('dynasty_dead_money').select('id, season, amount, player:players(full_name)').eq('team_id', teamId).order('season'),
    ])
    setRows(r.data ?? [])
    setDead(d.data ?? [])
  }, [teamId])
  useEffect(() => { setPid(''); load() }, [load])

  const choose = (id) => {
    const r = rows.find((x) => x.player_id === id)
    setPid(id)
    setSalary(r ? String(r.salary) : '')
    setYears(r ? String(Math.max(1, r.end_season - league.current_season + 1)) : '')
  }
  const run = (fn, args) => act.run(async () => { unwrap(await supabase.rpc(fn, args)); await load() }, 'Saved')

  return (
    <Card title="Fix a contract" subtitle="Changes are logged in Activity.">
      <div className="space-y-3">
        <Select aria-label="Team" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
          {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
        <Select aria-label="Player" value={pid} onChange={(e) => choose(e.target.value)}>
          <option value="">Choose a player…</option>
          {rows.map((r) => <option key={r.player_id} value={r.player_id}>{r.full_name} ({r.salary})</option>)}
        </Select>
        {pid && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Salary"><NumInput step="1" min="0" value={salary} onChange={setSalary} /></Field>
            <Field label="Seasons left, including this one"><NumInput step="1" min="1" value={years} onChange={setYears} /></Field>
          </div>
        )}
        <ActionStatus error={act.error} done={act.done} />
        <Button small disabled={!pid || act.busy} onClick={() => run('dynasty_edit_contract', { p_league: league.id, p_player: pid, p_salary: Number(salary), p_years: Number(years) })}>Save contract</Button>
        {dead.length > 0 && (
          <ul className="divide-y divide-rule rounded-lg border border-rule text-sm">
            {dead.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                <span>{d.season} · {d.player?.full_name} · {d.amount}</span>
                <Button small variant="ghost" disabled={act.busy} onClick={() => run('dynasty_clear_dead', { p_id: d.id })}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  )
}
