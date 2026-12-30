import { FootballBar } from '../components/TopBar'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import TeamLogo from '../components/TeamLogo'
import { ActionStatus, Button, Card, Empty, Field, Notice, Select, Stack, Tabs, TextInput, useAction } from '../ui'
import { buildRankings, DEFAULT_WEIGHTS } from './rankings'
import { botPick, teamForPick } from './draft'

const STRENGTH = [['0', 'Ignore'], ['0.25', 'Light'], ['0.5', 'Medium'], ['1', 'Heavy']]
const WEIGHT_FIELDS = [
  ['pastSos', 'Last season’s opponents', 'Credit for scoring against tough defenses'],
  ['nextSos', 'Next season’s opponents', 'Applies once the new schedule is loaded'],
  ['competition', 'Teammate competition', 'Teammates at his position leaving or arriving'],
]
const BOT_DELAY_MS = 500
// abbreviations other sources use, mapped to the ones our NFL data uses
const TEAM_ALIAS = { WAS: 'WSH', LA: 'LAR', JAC: 'JAX', GNB: 'GB', KAN: 'KC', NWE: 'NE', NOR: 'NO', SFO: 'SF', TAM: 'TB', LVR: 'LV' }
const NFL_TEAMS = new Set('ARI ATL BAL BUF CAR CHI CIN CLE DAL DEN DET GB HOU IND JAX KC LAC LAR LV MIA MIN NE NO NYG NYJ PHI PIT SEA SF TB TEN WSH'.split(' '))

/** "1, Jane Doe, QB, KC" per line. Defensive players and linemen are skipped. */
export function parseRookies(text) {
  const rows = [], bad = [], picks = new Set()
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const [pick, name, posRaw = '', teamRaw = ''] = line.split(/[,\t]/).map((x) => x.trim())
    const pos = posRaw.toUpperCase(), team = TEAM_ALIAS[teamRaw.toUpperCase()] ?? teamRaw.toUpperCase()
    const n = Number(pick)
    if (!Number.isInteger(n) || n < 1 || n > 300 || !name || !pos || !NFL_TEAMS.has(team) || picks.has(n)) { bad.push(line); continue }
    picks.add(n)
    if (['QB', 'RB', 'WR', 'TE'].includes(pos)) rows.push({ pick: n, name, pos, team })
  }
  return { rows, bad }
}

export default function MockDraft({ nav }) {
  const [setup, setSetup] = useState({ teams: 12, slot: 0, rounds: 15, clock: 60, rec: 1, weights: DEFAULT_WEIGHTS })
  const [draft, setDraft] = useState(null)
  const act = useAction()
  const [admin, setAdmin] = useState(false)
  useEffect(() => { supabase.rpc('is_platform_admin').then(({ data }) => setAdmin(!!data)) }, [])

  const start = () => act.run(async () => {
    const data = unwrap(await supabase.rpc('mock_draft_data', { p_rec: setup.rec }))
    const board = data.season ? buildRankings(data, setup) : []
    if (board.length < setup.teams * setup.rounds) {
      throw new Error('Not enough player stats are loaded for a draft this size yet. Try fewer teams or rounds, or check back soon.')
    }
    supabase.rpc('track_mock_draft').then(() => {})
    setDraft({ ...setup, slot: setup.slot || 1 + Math.floor(Math.random() * setup.teams), board, season: data.season,
      weeks: data.weeks_loaded, hasNext: data.next_games.length > 0, picks: [] })
  }, '')

  return (
    <>
    <FootballBar nav={nav} value="mock" />
    <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-medium tracking-wide">Mock draft</h1>
        <div className="flex gap-2">
          {draft && <Button variant="secondary" small onClick={() => setDraft(null)}>New draft</Button>}
        </div>
      </div>
      {draft ? <Room draft={draft} setDraft={setDraft} /> : <Setup setup={setup} setSetup={setSetup} start={start} act={act} />}
      {!draft && admin && <RookieLoader />}
      {!draft && <p className="text-xs text-muted">Rookie projections use draft and stats history from nflverse, CC BY 4.0.</p>}
    </div>
    </>
  )
}

function RookieLoader() {
  const [year, setYear] = useState(String(new Date().getFullYear()))
  const [text, setText] = useState('')
  const act = useAction()
  const save = (e) => {
    e.preventDefault()
    act.run(async () => {
      const { rows, bad } = parseRookies(text)
      if (bad.length) throw new Error(`Fix these lines first: ${bad.slice(0, 3).join(' | ')}`)
      if (!rows.length) throw new Error('No quarterbacks, running backs, receivers or tight ends found.')
      unwrap(await supabase.rpc('mock_set_rookies', { p_season: Number(year), p_rows: rows }))
    }, 'Rookie class saved')
  }
  return (
    <Card title="Load the rookie class" subtitle="Only you see this. Paste after the NFL draft; saving replaces that year's list.">
      <form className="space-y-3" onSubmit={save}>
        <Field label="Draft year"><TextInput required inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} /></Field>
        <Field label="One player per line" hint="Overall pick, name, position, team">
          <textarea rows={6} required value={text} onChange={(e) => setText(e.target.value)}
            className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink" />
        </Field>
        <ActionStatus error={act.error} done={act.done} />
        <Button type="submit" disabled={act.busy}>Save rookie class</Button>
      </form>
    </Card>
  )
}

function Setup({ setup, setSetup, start, act }) {
  const set = (k) => (e) => setSetup((s) => ({ ...s, [k]: Number(e.target.value) }))
  const options = (list) => list.map(([v, l]) => <option key={v} value={v}>{l}</option>)
  const nums = (list) => options(list.map((n) => [n, n]))
  return (
    <Stack>
      <Card title="Your draft" subtitle="Snake order against computer teams. Free, and nothing here touches your leagues.">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Teams"><Select value={setup.teams} onChange={(e) => setSetup((s) => ({ ...s, teams: Number(e.target.value), slot: 0 }))}>{nums([8, 10, 12, 14])}</Select></Field>
          <Field label="Your pick"><Select value={setup.slot} onChange={set('slot')}><option value={0}>Random</option>{nums(Array.from({ length: setup.teams }, (_, i) => i + 1))}</Select></Field>
          <Field label="Rounds"><Select value={setup.rounds} onChange={set('rounds')}>{nums([10, 13, 15, 16])}</Select></Field>
          <Field label="Pick clock"><Select value={setup.clock} onChange={set('clock')}>{options([[0, 'Off'], [30, '30 seconds'], [60, '60 seconds'], [90, '90 seconds']])}</Select></Field>
          <Field label="Scoring"><Select value={setup.rec} onChange={set('rec')}>{options([[1, 'PPR'], [0.5, 'Half PPR'], [0, 'Standard']])}</Select></Field>
        </div>
      </Card>
      <Card title="What the rankings weigh" subtitle="Unlocked builds its own board from last season’s games. Tune it your way.">
        <div className="space-y-3">
          {WEIGHT_FIELDS.map(([key, label, hint]) => (
            <Field key={key} label={label} hint={hint}>
              <Select value={String(setup.weights[key])} onChange={(e) => setSetup((s) => ({ ...s, weights: { ...s.weights, [key]: Number(e.target.value) } }))}>
                {options(STRENGTH)}
              </Select>
            </Field>
          ))}
        </div>
      </Card>
      <ActionStatus error={act.error} />
      <Button onClick={start} disabled={act.busy}>{act.busy ? 'Building rankings…' : 'Start mock draft'}</Button>
    </Stack>
  )
}

function Room({ draft, setDraft }) {
  const { teams, rounds, slot, board, picks, clock } = draft
  const [tab, setTab] = useState('players')
  const [pos, setPos] = useState('ALL')
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState('')
  const [left, setLeft] = useState(clock)

  const total = teams * rounds
  const done = picks.length >= total
  const onClock = done ? -1 : teamForPick(picks.length, teams)
  const myTurn = onClock === slot - 1
  const taken = useMemo(() => new Set(picks.map((p) => p.id)), [picks])
  const available = useMemo(() => board.filter((p) => !taken.has(p.id)), [board, taken])
  const rosters = useMemo(() => {
    const r = Array.from({ length: teams }, () => [])
    picks.forEach((p, i) => r[teamForPick(i, teams)].push(p))
    return r
  }, [picks, teams])

  const make = useCallback((player) => {
    setDraft((d) => (d.picks.length === picks.length ? { ...d, picks: [...d.picks, player] } : d))
    setOpen('')
  }, [setDraft, picks.length])
  const auto = useCallback(() => make(botPick(available, rosters[onClock], rounds)), [make, available, rosters, onClock, rounds])

  // computer teams pick after a short pause
  useEffect(() => {
    if (done || myTurn) return
    const t = setTimeout(auto, BOT_DELAY_MS)
    return () => clearTimeout(t)
  }, [done, myTurn, auto])

  // your clock: auto-pick when it runs out
  useEffect(() => { setLeft(clock) }, [picks.length, clock])
  useEffect(() => {
    if (!myTurn || !clock) return
    if (left <= 0) { auto(); return }
    const t = setTimeout(() => setLeft((n) => n - 1), 1000)
    return () => clearTimeout(t)
  }, [myTurn, clock, left, auto])

  const shown = available.filter((p) => (pos === 'ALL' || p.pos === pos) && p.name.toLowerCase().includes(search.trim().toLowerCase())).slice(0, 60)
  const round = Math.floor(picks.length / teams) + 1
  const last = picks.at(-1)

  return (
    <Stack>
      <Notice tone={myTurn ? 'success' : 'info'}>
        {done ? 'Draft complete. Your team is under My team.'
          : myTurn ? `Your pick: round ${round}, pick ${picks.length + 1}${clock ? `. ${left} seconds left` : ''}`
          : `Round ${round}: team ${onClock + 1} is picking…`}
        {last && !done && <div className="text-xs">Last pick: {last.name} ({last.pos})</div>}
      </Notice>
      {draft.weeks < 14 && <Notice tone="warn">Only {draft.weeks} weeks of {draft.season} stats are loaded, so these rankings are rough.</Notice>}
      <Tabs tabs={[{ id: 'players', label: 'Players' }, { id: 'mine', label: 'My team' }, { id: 'board', label: 'Board' }]} value={tab} onChange={setTab} />

      {tab === 'players' && (
        <Card title="Available" subtitle={`Built from ${draft.season} games${draft.hasNext ? ' and next season’s schedule' : ''}. Tap a player to see why he ranks here.`}>
          <div className="mb-3 grid grid-cols-2 gap-2">
            <Select aria-label="Position" value={pos} onChange={(e) => setPos(e.target.value)}>
              {['ALL', 'QB', 'RB', 'WR', 'TE', 'K', 'DEF'].map((p) => <option key={p} value={p}>{p === 'ALL' ? 'All positions' : p}</option>)}
            </Select>
            <TextInput aria-label="Search players" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {shown.length === 0 ? <Empty>No players match.</Empty> : (
            <ul className="divide-y divide-line">
              {shown.map((p) => (
                <li key={p.id} className="py-2">
                  <div className="flex items-center gap-2">
                    <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-expanded={open === p.id}
                      onClick={() => setOpen(open === p.id ? '' : p.id)}>
                      <span className="w-8 shrink-0 text-sm text-muted">{p.rank}</span>
                      <TeamLogo abbr={p.team} size={22} />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{p.name}{p.injury && <span className="ml-1 text-out">{p.injury}</span>}</span>
                        <span className="block text-xs text-muted">{p.rookie ? 'Rookie ' : ''}{p.pos}, {p.team ?? 'no team'}, projected {Math.round(p.projected)}</span>
                      </span>
                    </button>
                    {myTurn && <Button small onClick={() => make(p)}>Draft</Button>}
                  </div>
                  {open === p.id && <Why p={p} />}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {tab === 'mine' && (
        <Card title="My team" subtitle={`Picking from spot ${slot}`}>
          {rosters[slot - 1].length === 0 ? <Empty>Your picks will show here.</Empty> : (
            <ul className="divide-y divide-line">
              {['QB', 'RB', 'WR', 'TE', 'K', 'DEF'].flatMap((g) => rosters[slot - 1].filter((p) => p.pos === g)).map((p) => (
                <li key={p.id} className="flex items-center gap-2 py-2 text-sm">
                  <span className="w-9 shrink-0 text-muted">{p.pos}</span><TeamLogo abbr={p.team} size={20} />
                  <span className="min-w-0 flex-1 truncate">{p.name}</span><span className="text-muted">{Math.round(p.projected)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {tab === 'board' && (
        <Card title="Draft board">
          {picks.length === 0 ? <Empty>No picks yet.</Empty> : (
            <ol className="divide-y divide-line">
              {picks.map((p, i) => (
                <li key={p.id} className={`flex gap-2 py-1.5 text-sm ${teamForPick(i, teams) === slot - 1 ? 'font-semibold text-brand' : ''}`}>
                  <span className="w-12 shrink-0 text-muted">{Math.floor(i / teams) + 1}.{(i % teams) + 1}</span>
                  <span className="min-w-0 flex-1 truncate">{p.name} ({p.pos})</span>
                  <span className="text-muted">Team {teamForPick(i, teams) + 1}</span>
                </li>
              ))}
            </ol>
          )}
        </Card>
      )}
    </Stack>
  )
}

function Why({ p }) {
  const effect = (f) => (Math.abs(f - 1) < 0.005 ? 'no change' : `${f > 1 ? '+' : ''}${Math.round((f - 1) * 100)}%`)
  const rows = p.rookie ? [
    ['NFL draft pick', `No. ${p.pick} overall`],
    ['Based on', 'rookies taken in that range, 2015 to 2025'],
    ...(p.vacated == null ? [] : [['Work open on his team', `${Math.round(p.vacated * 100)}%`], ['Effect', effect(p.compAdj)]]),
    ['Next season’s opponents', p.nextFactor == null ? 'schedule not loaded' : p.nextFactor > 1.03 ? 'easier than average' : p.nextFactor < 0.97 ? 'tougher than average' : 'about average'],
  ] : [
    ['Points per game', `${p.ppg.toFixed(1)} in ${p.games} games`],
    ['After opponent strength', `${p.adjPpg.toFixed(1)} per game`],
    ['Expected games', p.expected.toFixed(1)],
    ['Next season’s opponents', p.nextFactor == null ? 'schedule not loaded' : p.nextFactor > 1.03 ? 'easier than average' : p.nextFactor < 0.97 ? 'tougher than average' : 'about average'],
    ...(p.share == null ? [] : [['Share of position touches', `${Math.round(p.share * 100)}%`], ['Teammate changes', effect(p.compAdj)]]),
  ]
  return (
    <dl className="mt-2 rounded-lg bg-mist px-3 py-2 text-xs">
      {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-3 py-0.5"><dt className="text-muted">{k}</dt><dd>{v}</dd></div>)}
    </dl>
  )
}
