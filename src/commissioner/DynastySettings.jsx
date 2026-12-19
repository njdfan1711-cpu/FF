import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, Notice, NumInput, Select, Stack, TextInput, Toggle, useAction, useLeague } from '../ui'
import { toNum } from '../lib/rules'

const FIELDS = [
  ['dynasty_cap', 'Salary cap', 1, 100000],
  ['dynasty_min_salary', 'Minimum salary', 0, 1000],
  ['dynasty_min_years', 'Shortest contract (seasons)', 1, 6],
  ['dynasty_max_years', 'Longest contract (seasons)', 1, 6],
  ['dynasty_dead_pct', 'Dead money %', 0, 100],
  ['dynasty_raise_pct', 'Extension raise %', 0, 200],
  ['dynasty_offseason_rounds', 'Offseason draft rounds', 1, 30],
  ['dynasty_tags_per_team', 'Franchise tags per team (0 = off)', 0, 5],
  ['dynasty_tag_pct', 'Franchise tag raise %', 0, 300],
]

const scaleText = (a) => (Array.isArray(a) ? a.join(', ') : '')
/** "18, 14, 11" -> [18, 14, 11], or null when it is not a list of percentages */
function parseScale(text) {
  const parts = String(text).split(/[,\s]+/).filter(Boolean)
  if (parts.length < 1 || parts.length > 40) return null
  const nums = parts.map(Number)
  return nums.every((n) => Number.isFinite(n) && n >= 0 && n <= 100) ? nums : null
}

export default function DynastySettings() {
  const { league, reload } = useLeague()
  const [form, setForm] = useState(() => Object.fromEntries(FIELDS.map(([k]) => [k, String(league[k] ?? '')])))
  const [startup, setStartup] = useState(() => scaleText(league.dynasty_startup_scale))
  const [offseason, setOffseason] = useState(() => scaleText(league.dynasty_offseason_scale))
  const [rookieOnly, setRookieOnly] = useState(!!league.dynasty_rookie_draft_only)
  const [rookies, setRookies] = useState(null)
  const act = useAction()

  useEffect(() => {
    supabase.from('players').select('id', { count: 'exact', head: true }).eq('experience', 0).then(({ count }) => setRookies(count ?? 0))
  }, [])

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
    if (patch.dynasty_min_years > patch.dynasty_max_years) { act.setError('The shortest contract cannot be longer than the longest.'); return }
    const a = parseScale(startup), b = parseScale(offseason)
    if (!a) { act.setError('Startup draft salaries: enter percentages of the cap separated by commas, like 18, 14, 11.'); return }
    if (!b) { act.setError('Offseason draft salaries: enter percentages of the cap separated by commas, like 7, 4.5, 2.5.'); return }
    patch.dynasty_startup_scale = a
    patch.dynasty_offseason_scale = b
    patch.dynasty_rookie_draft_only = rookieOnly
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
          <Field label="Startup draft salaries (percent of the cap, by round)" hint={`Round 1, round 2, and so on. With a cap of ${form.dynasty_cap || league.dynasty_cap}, the first round costs about ${Math.round(((parseScale(startup)?.[0] ?? 0) * (Number(form.dynasty_cap) || league.dynasty_cap)) / 100)}. Rounds past the list cost the minimum salary.`}>
            <TextInput value={startup} onChange={(e) => setStartup(e.target.value)} />
          </Field>
          <Field label="Offseason draft salaries (percent of the cap, by round)" hint="Used for every draft after the startup draft.">
            <TextInput value={offseason} onChange={(e) => setOffseason(e.target.value)} />
          </Field>
          <Toggle checked={rookieOnly} onChange={setRookieOnly} label="Offseason drafts are rookies only"
            hint={rookies === null ? '' : rookies > 0 ? `${rookies} rookies are in your player list. The startup draft is not affected.` : 'No rookies are flagged yet. Run Load all NFL players (Commissioner tools, NFL data) first, or this would leave the draft empty.'} />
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
