import { useMemo, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Field, Notice, Select, Spinner, Stack, useAction, useLeague } from '../ui'
import { downloadCsv } from '../lib/csv'
import { SAMPLE_CSV, autoMapTeams, buildPlayerIndex, matchPlayer, normName, readRosterCsv } from '../lib/rosterImport'
import { positionsFor, rosterLimit } from '../lib/lineup'

const SKIP = '__skip__'
const input = 'w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none'

/** The whole player list (the table is read 1,000 rows at a time). */
async function loadPlayerPool(positions) {
  const all = []
  for (let from = 0; ; from += 1000) {
    const rows = unwrap(await supabase.from('players').select('id, full_name, position, nfl_team')
      .in('position', positions).order('id').range(from, from + 999))
    all.push(...rows)
    if (rows.length < 1000) return all
  }
}

const label = (p) => `${p.full_name} (${[p.position, p.nfl_team].filter(Boolean).join(' · ')})`

/** Pick the right player for a row that couldn't be matched on its own: suggestions, plus a search box over the whole list. */
function PlayerPicker({ row, pool, value, onChange }) {
  const [q, setQ] = useState('')
  const found = useMemo(() => {
    const k = normName(q)
    if (k.length < 3) return []
    return pool.filter((p) => normName(p.full_name).includes(k)).slice(0, 8)
  }, [q, pool])
  const options = [...(q.length >= 3 ? found : row.options)]
  if (value && value !== SKIP && !options.some((o) => o.id === value)) {
    const cur = pool.find((p) => p.id === value)
    if (cur) options.unshift(cur)
  }
  return (
    <div className="mt-2 grid gap-2 sm:grid-cols-2">
      <Select aria-label={`Player for ${row.raw}`} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        {options.map((p) => <option key={p.id} value={p.id}>{label(p)}</option>)}
        <option value={SKIP}>Skip this player</option>
      </Select>
      <input className={input} placeholder="Search a different name" value={q} onChange={(e) => setQ(e.target.value)} aria-label={`Search for ${row.raw}`} />
    </div>
  )
}

export default function ImportRosters() {
  const { league, teams, reload } = useLeague()
  const [text, setText] = useState('')
  const [fileName, setFileName] = useState('')
  const [parsed, setParsed] = useState(null)       // { teams, hasPlayers, problems }
  const [pool, setPool] = useState([])
  const [teamMap, setTeamMap] = useState({})       // CSV team name -> league team id ('' = skip)
  const [picks, setPicks] = useState({})           // "team|line" -> player id, or SKIP
  const [mode, setMode] = useState('replace')
  const [rename, setRename] = useState(false)
  const [result, setResult] = useState(null)
  const read = useAction()
  const apply = useAction()
  const limit = rosterLimit(league)

  const readText = async (raw) => {
    const r = readRosterCsv(raw)
    setParsed(r); setResult(null); setPicks({})
    if (r.problems.length) return
    setTeamMap(autoMapTeams(r.teams.map((t) => t.name), teams))
    if (r.hasPlayers && pool.length === 0) setPool(await loadPlayerPool(positionsFor(league)))
  }
  const onFile = async (e) => {
    const f = e.target.files?.[0]
    if (!f) return
    setFileName(f.name)
    const raw = await f.text()
    setText(raw)
    read.run(() => readText(raw), 'File read')
  }

  // every row matched against our player list, with any choice the commissioner made on top
  const index = useMemo(() => buildPlayerIndex(pool), [pool])
  const rows = useMemo(() => {
    if (!parsed?.hasPlayers || pool.length === 0) return []
    return parsed.teams.flatMap((t) => t.players.map((p) => {
      const m = matchPlayer(p, index)
      const k = `${t.name}|${p.line}`
      const chosen = picks[k]
      const player = chosen && chosen !== SKIP ? pool.find((x) => x.id === chosen) : m.status === 'matched' ? m.player : null
      return { key: k, team: t.name, ...p, match: m, chosen, player, skipped: chosen === SKIP }
    }))
  }, [parsed, pool, index, picks])

  const needs = rows.filter((r) => r.match.status !== 'matched' && !r.chosen)
  const toImport = rows.filter((r) => r.player)
  const mapped = (parsed?.teams ?? []).filter((t) => teamMap[t.name])
  const used = mapped.map((t) => teamMap[t.name])
  const dupTeam = used.find((id, i) => used.indexOf(id) !== i)
  const dupName = dupTeam ? teams.find((t) => t.id === dupTeam)?.name : null
  const countFor = (csvName) => toImport.filter((r) => r.team === csvName).length

  const run = () => apply.run(async () => {
    const payload = mapped.map((t) => ({
      team_id: teamMap[t.name],
      new_name: rename ? t.name : '',
      players: toImport.filter((r) => r.team === t.name).map((r) => ({ player_id: r.player.id, draft_round: r.draft_round, years_kept: r.years_kept })),
    }))
    const res = unwrap(await supabase.rpc('import_rosters', { p_league: league.id, p_teams: payload, p_replace: parsed.hasPlayers && mode === 'replace' }))
    setResult(res)
    await reload()
  }, 'Import finished')

  const reset = () => { setParsed(null); setText(''); setFileName(''); setResult(null); setPicks({}); apply.setDone?.(''); apply.setError?.('') }

  return (
    <Stack>
      <Card title="Import rosters from a CSV" subtitle="Bring in team names and rosters from a spreadsheet, for example when moving a league over from another site.">
        <div className="space-y-3 text-sm text-muted">
          <p>
            One row per player. Only <b className="text-ink">team</b> and <b className="text-ink">player</b> are needed; the other columns are optional:
            <b className="text-ink"> position</b>, <b className="text-ink">nfl_team</b> (both help tell apart players with the same name),
            <b className="text-ink"> draft_round</b> and <b className="text-ink">years_kept</b> (these set up keeper eligibility).
            A file with only a <b className="text-ink">team</b> column renames teams.
          </p>
          <p>Names are matched to the player list for you, so “Amon Ra St Brown”, “Patrick Mahomes KC - QB” and “Chiefs D/ST” all work. Anything unclear is shown for you to settle before anything is saved.</p>
          <p>Teams must already exist in this league (each GM creates theirs when they join), so the file’s team names are matched to those teams.</p>
        </div>
        <div className="mt-3"><Button variant="secondary" small onClick={() => downloadCsv('roster-import-sample.csv', SAMPLE_CSV)}>Download a sample file</Button></div>

        <div className="mt-4 space-y-3">
          <Field label="Upload a CSV file">
            <input type="file" accept=".csv,.txt,text/csv,text/plain" onChange={onFile} aria-label="Upload a CSV file"
              className="block w-full text-sm text-muted file:mr-3 file:rounded-full file:border-0 file:bg-brand-soft file:px-4 file:py-2 file:text-sm file:font-medium file:text-brand-dark hover:file:bg-brand-soft/70" />
            {fileName && <div className="mt-1 text-xs text-muted">{fileName}</div>}
          </Field>
          <Field label="…or paste it here">
            <textarea className={`${input} font-mono`} rows={5} value={text} onChange={(e) => setText(e.target.value)}
              placeholder={'team,player,position,nfl_team\nTeam One,Patrick Mahomes,QB,KC'} aria-label="Paste CSV text" />
          </Field>
          <ActionStatus error={read.error} />
          <Button disabled={read.busy || !text.trim()} onClick={() => read.run(() => readText(text), 'File read')}>{read.busy ? 'Reading…' : 'Read file'}</Button>
        </div>
      </Card>

      {parsed?.problems?.length > 0 && <Notice tone="error">{parsed.problems.map((p) => <div key={p}>{p}</div>)}</Notice>}

      {parsed && parsed.problems.length === 0 && !result && (
        <>
          <Card title="1. Match teams" subtitle={`${parsed.teams.length} team${parsed.teams.length === 1 ? '' : 's'} in the file. Pick which team in your league each one belongs to, or skip it.`}>
            <ul className="divide-y divide-rule rounded-lg border border-rule">
              {parsed.teams.map((t) => (
                <li key={t.name} className="grid items-center gap-2 px-3 py-2.5 sm:grid-cols-[1fr_1fr]">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-ink">{t.name}</div>
                    <div className="text-xs text-muted">{parsed.hasPlayers ? `${t.players.length} player${t.players.length === 1 ? '' : 's'} in the file` : 'name only'}</div>
                  </div>
                  <Select aria-label={`League team for ${t.name}`} value={teamMap[t.name] ?? ''} onChange={(e) => setTeamMap((m) => ({ ...m, [t.name]: e.target.value }))}>
                    <option value="">Skip this team</option>
                    {teams.map((x) => <option key={x.id} value={x.id}>{x.name}{x.owner?.display_name ? ` (${x.owner.display_name})` : ''}</option>)}
                  </Select>
                </li>
              ))}
            </ul>
            {dupName && <div className="mt-3"><Notice tone="error">Two teams in the file are matched to “{dupName}”. Each league team can only be used once.</Notice></div>}
          </Card>

          {parsed.hasPlayers && (
            <Card title="2. Check players" subtitle="Players are matched by name to the NFL player list.">
              {pool.length === 0 ? <Spinner /> : (
                <>
                  <div className="mb-3 flex flex-wrap gap-2 text-sm">
                    <Badge tone="alive">{rows.filter((r) => r.match.status === 'matched').length} matched</Badge>
                    {needs.length > 0 && <Badge tone="gold">{needs.length} need a choice</Badge>}
                    {rows.filter((r) => r.skipped).length > 0 && <Badge tone="neutral">{rows.filter((r) => r.skipped).length} skipped</Badge>}
                  </div>
                  {rows.filter((r) => r.match.status !== 'matched').length === 0 ? (
                    <p className="text-sm text-muted">Every player was matched.</p>
                  ) : (
                    <ul className="divide-y divide-rule rounded-lg border border-rule">
                      {rows.filter((r) => r.match.status !== 'matched').map((r) => (
                        <li key={r.key} className={`px-3 py-2.5 ${!r.chosen ? 'bg-gold-soft/60' : ''}`}>
                          <div className="text-sm">
                            <span className="font-semibold text-ink">“{r.raw}”</span>
                            <span className="text-muted"> · {r.team} · line {r.line} · </span>
                            <span className="text-xs font-medium uppercase tracking-wide text-muted">{r.match.status === 'ambiguous' ? 'more than one match' : 'no match found'}</span>
                          </div>
                          <PlayerPicker row={{ ...r, options: r.match.options }} pool={pool} value={r.chosen} onChange={(v) => setPicks((p) => ({ ...p, [r.key]: v }))} />
                        </li>
                      ))}
                    </ul>
                  )}

                  <details className="mt-4">
                    <summary className="cursor-pointer text-sm font-medium text-brand">See every roster as it will be imported</summary>
                    <div className="mt-3 space-y-3">
                      {parsed.teams.map((t) => (
                        <div key={t.name}>
                          <div className="text-sm font-semibold text-ink">{t.name} <span className="font-normal text-muted">· {countFor(t.name)} players{limit && countFor(t.name) > limit ? ` (your roster limit is ${limit})` : ''}</span></div>
                          <div className="mt-1 text-xs text-muted">{toImport.filter((r) => r.team === t.name).map((r) => r.player.full_name).join(', ') || 'No players'}</div>
                        </div>
                      ))}
                    </div>
                  </details>
                </>
              )}
            </Card>
          )}

          <Card title={parsed.hasPlayers ? '3. Import' : '2. Import'} subtitle="Nothing is saved until you press Import. Every import is recorded in the Activity log.">
            <div className="space-y-4">
              {parsed.hasPlayers && (
                <fieldset className="space-y-2 text-sm">
                  <legend className="mb-1 font-medium text-ink">What should happen to players already on these teams?</legend>
                  <label className="flex items-start gap-2"><input type="radio" name="mode" checked={mode === 'replace'} onChange={() => setMode('replace')} className="mt-1" />
                    <span><b className="text-ink">Replace each roster with the file.</b> <span className="text-muted">Anyone not in the file is dropped and becomes a free agent. Players already on the team keep their draft round and keeper history unless the file gives new values.</span></span></label>
                  <label className="flex items-start gap-2"><input type="radio" name="mode" checked={mode === 'add'} onChange={() => setMode('add')} className="mt-1" />
                    <span><b className="text-ink">Add to current rosters.</b> <span className="text-muted">Nobody is dropped. A player who is already on a different team is skipped.</span></span></label>
                </fieldset>
              )}
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={rename} onChange={(e) => setRename(e.target.checked)} className="mt-1" />
                <span><b className="text-ink">Rename each team to the name in the file.</b> <span className="text-muted">Leave off to keep the names GMs chose.</span></span></label>

              <p className="text-sm text-ink">
                {mapped.length} team{mapped.length === 1 ? '' : 's'}
                {parsed.hasPlayers ? `, ${toImport.length} player${toImport.length === 1 ? '' : 's'}` : ''} will be imported.
                {needs.length > 0 && <span className="text-gold"> {needs.length} player{needs.length === 1 ? ' still needs' : 's still need'} a choice above and will be skipped if you leave {needs.length === 1 ? 'it' : 'them'}.</span>}
              </p>
              <ActionStatus error={apply.error} />
              <Button disabled={apply.busy || mapped.length === 0 || !!dupTeam} onClick={run}>{apply.busy ? 'Importing…' : 'Import'}</Button>
            </div>
          </Card>
        </>
      )}

      {result && (
        <Card title="Import finished" subtitle="Everything below has been saved.">
          <div className="flex flex-wrap gap-2 text-sm">
            <Badge tone="alive">{result.teams} team{result.teams === 1 ? '' : 's'}</Badge>
            <Badge tone="brand">{result.added} added</Badge>
            {result.updated > 0 && <Badge tone="brand">{result.updated} updated</Badge>}
            {result.dropped > 0 && <Badge tone="neutral">{result.dropped} dropped</Badge>}
            {result.renamed > 0 && <Badge tone="neutral">{result.renamed} renamed</Badge>}
            {result.skipped.length > 0 && <Badge tone="gold">{result.skipped.length} skipped</Badge>}
          </div>
          {result.skipped.length > 0 && (
            <div className="mt-3">
              <Notice tone="warn">
                <div className="mb-1 font-medium">Not imported:</div>
                <ul className="list-disc pl-5">{result.skipped.map((s, i) => <li key={i}>{s.player} ({s.team}): {s.reason}</li>)}</ul>
              </Notice>
            </div>
          )}
          <div className="mt-4"><Button variant="secondary" onClick={reset}>Import another file</Button></div>
        </Card>
      )}
    </Stack>
  )
}
