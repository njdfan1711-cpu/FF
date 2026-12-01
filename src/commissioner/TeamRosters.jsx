import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Field, Notice, NumInput, Select, Spinner, Stack, TextInput, useAction, useLeague } from '../ui'
import { toNum } from '../lib/rules'

export default function TeamRosters() {
  const { league, teams } = useLeague()
  const [teamId, setTeamId] = useState(teams[0]?.id ?? '')
  const [rows, setRows] = useState(null)
  const act = useAction()

  const load = useCallback(async () => {
    if (!teamId) { setRows([]); return }
    try {
      setRows(unwrap(await supabase.from('v_keeper_candidates').select('*')
        .eq('league_id', league.id).eq('team_id', teamId)
        .order('draft_round', { ascending: true, nullsFirst: false })))
    } catch (e) {
      act.setError(e.message)
      setRows([])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [league.id, teamId])

  useEffect(() => { setRows(null); load() }, [load])

  if (teams.length === 0) return <Empty>No teams yet.</Empty>

  return (
    <Stack>
      <Card
        title="Team rosters"
        subtitle="Set up existing rosters with their keeper history, fix mistakes, or make a trade. Every change is logged."
      >
        <Field label="Team">
          <Select value={teamId} onChange={(e) => { act.setError(''); act.setDone(''); setTeamId(e.target.value) }}>
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.owner?.display_name})</option>)}
          </Select>
        </Field>
        <div className="mt-3"><ActionStatus error={act.error} done={act.done} /></div>

        {rows === null ? <Spinner /> : rows.length === 0 ? (
          <div className="mt-3"><Empty>No players on this roster.</Empty></div>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {rows.map((r) => (
              <RosterRow
                key={`${r.roster_entry_id}-${r.draft_round}-${r.years_kept}`}
                row={r} teams={teams} currentTeam={teamId} act={act} onChanged={load}
              />
            ))}
          </ul>
        )}
      </Card>

      <AddPlayer league={league} teamId={teamId} act={act} onChanged={load} />
    </Stack>
  )
}

function RosterRow({ row, teams, currentTeam, act, onChanged }) {
  const [round, setRound] = useState(row.draft_round == null ? '' : String(row.draft_round))
  const [kept, setKept] = useState(String(row.years_kept))
  const [moveTo, setMoveTo] = useState('')
  const dirty = round !== (row.draft_round == null ? '' : String(row.draft_round)) || kept !== String(row.years_kept)

  const save = () => act.run(async () => {
    const r = toNum(round), k = toNum(kept, 0)
    if (r !== null && (!Number.isInteger(r) || r < 1)) throw new Error('Drafted round must be a whole number, or blank for a free agent.')
    if (!Number.isInteger(k) || k < 0) throw new Error('Times kept must be 0 or more.')
    unwrap(await supabase.from('roster_entries').update({ draft_round: r, years_kept: k }).eq('id', row.roster_entry_id))
    await onChanged()
  }, `${row.full_name} updated`)

  const drop = () => {
    if (!window.confirm(`Drop ${row.full_name}? He goes back to the free agent pool.`)) return
    act.run(async () => {
      unwrap(await supabase.rpc('drop_player', { p_entry: row.roster_entry_id }))
      await onChanged()
    }, `${row.full_name} dropped`)
  }

  const move = () => act.run(async () => {
    unwrap(await supabase.rpc('move_player', { p_entry: row.roster_entry_id, p_to_team: moveTo }))
    await onChanged()
  }, `${row.full_name} moved. His draft round and keeper history went with him.`)

  return (
    <li className="space-y-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-medium">{row.full_name}</span>{' '}
          <span className="text-sm text-muted">{row.position} {row.nfl_team}</span>
        </div>
        {row.ineligible_reason
          ? <Badge tone="out">{row.ineligible_reason}</Badge>
          : <Badge tone="gold">Keeper cost: round {row.cost_round}</Badge>}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Drafted round" hint="Blank = free agent">
          <NumInput step="1" min="1" value={round} onChange={setRound} />
        </Field>
        <Field label="Times kept"><NumInput step="1" min="0" value={kept} onChange={setKept} /></Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button small onClick={save} disabled={!dirty || act.busy}>Save</Button>
        <Select aria-label={`Move ${row.full_name} to`} value={moveTo} onChange={(e) => setMoveTo(e.target.value)} className="!w-auto">
          <option value="">Move to…</option>
          {teams.filter((t) => t.id !== currentTeam).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
        <Button variant="secondary" small onClick={move} disabled={!moveTo || act.busy}>Move</Button>
        <Button variant="ghost" small onClick={drop} disabled={act.busy} className="!text-out">Drop</Button>
      </div>
    </li>
  )
}

function AddPlayer({ league, teamId, act, onChanged }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState(null)
  const [round, setRound] = useState('')
  const [kept, setKept] = useState('0')
  const search = useAction()

  const find = (e) => {
    e.preventDefault()
    const term = q.trim()
    if (term.length < 2) return
    search.run(async () => {
      setResults(unwrap(await supabase.from('players').select('id, full_name, position, nfl_team')
        .ilike('full_name', `%${term}%`).order('full_name').limit(10)))
    }, '')
  }

  const add = (p) => act.run(async () => {
    const r = toNum(round), k = toNum(kept, 0)
    if (r !== null && (!Number.isInteger(r) || r < 1)) throw new Error('Drafted round must be a whole number, or blank for a free agent.')
    if (!Number.isInteger(k) || k < 0) throw new Error('Times kept must be 0 or more.')
    unwrap(await supabase.from('roster_entries').insert({
      league_id: league.id, team_id: teamId, player_id: p.id,
      acquired_via: r === null ? 'free_agent' : 'draft', draft_round: r, years_kept: k,
    }))
    await onChanged()
  }, `${p.full_name} added`)

  return (
    <Card title="Add a player" subtitle="Give him the round he was drafted in and how many times he's been kept, so keeper costs come out right.">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Drafted round" hint="Blank = free agent"><NumInput step="1" min="1" value={round} onChange={setRound} /></Field>
        <Field label="Times kept already"><NumInput step="1" min="0" value={kept} onChange={setKept} /></Field>
      </div>
      <form onSubmit={find} className="mt-3 flex gap-2">
        <TextInput placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search players" />
        <Button type="submit" variant="secondary" disabled={search.busy}>Search</Button>
      </form>
      <div className="mt-3"><ActionStatus error={search.error} /></div>
      {results && results.length === 0 && (
        <Notice tone="info">
          No players found. The player list fills in as NFL stats are pulled, so run the poller on a finished week first (README step 4).
        </Notice>
      )}
      {results && results.length > 0 && (
        <ul className="mt-2 divide-y divide-line">
          {results.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 py-2">
              <span><span className="font-medium">{p.full_name}</span> <span className="text-sm text-muted">{p.position} {p.nfl_team}</span></span>
              <Button small onClick={() => add(p)} disabled={act.busy || !teamId}>Add</Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
