import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Notice, NumInput, Select, Spinner, Stack, TextInput, useAction, useLeague } from '../ui'
import { fmtPts, positionsFor, rosterLimit } from '../lib/lineup'
import PlayerLink from '../components/PlayerLink'
import TeamLogo from '../components/TeamLogo'
import StatusPills from '../components/StatusPills'

const POS_TONE = { QB: 'brand', RB: 'alive', WR: 'gold', TE: 'out', K: 'neutral', DEF: 'neutral', DL: 'neutral', LB: 'neutral', DB: 'neutral' }

export default function PlayersTab() {
  const { league, teams, myTeam } = useLeague()
  const season = league.current_season
  const blind = !!league.waiver_blind_bid
  const [q, setQ] = useState('')
  const [pos, setPos] = useState('')
  const [list, setList] = useState(null)
  const [mode, setMode] = useState('all')
  const [count, setCount] = useState(60)
  const [roster, setRoster] = useState([])
  const [bids, setBids] = useState([])
  const [recent, setRecent] = useState([])
  const [budget, setBudget] = useState(null)
  const [active, setActive] = useState(null) // player being added / bid on
  const [amount, setAmount] = useState('0')
  const [drop, setDrop] = useState('')
  const [error, setError] = useState('')
  const act = useAction()
  const limit = rosterLimit(league)
  const full = roster.length >= limit

  const loadList = useCallback(async () => {
    try {
      setList(unwrap(await supabase.rpc('player_list', { p_league: league.id, p_q: q.trim() || null, p_pos: pos || null, p_mode: mode, p_limit: count, p_offset: 0 })))
      setError('')
    } catch (e) { setError(e.message); setList((l) => l ?? []) }
  }, [league.id, q, pos, mode, count])

  const loadMine = useCallback(async () => {
    try {
      const [r, b, t, bu] = await Promise.all([
        myTeam ? supabase.from('roster_entries').select('player_id, players(full_name, position, nfl_team)').eq('team_id', myTeam.id).eq('active', true) : { data: [] },
        supabase.from('waiver_bids').select('id, team_id, amount, status, note, processed_at, created_at, player:players!waiver_bids_player_id_fkey(full_name), dropped:players!waiver_bids_drop_player_id_fkey(full_name)')
          .eq('league_id', league.id).eq('season', season).order('created_at', { ascending: false }).limit(60),
        supabase.from('transactions').select('id, team_id, kind, amount, created_at, player_in:players!transactions_player_in_fkey(full_name), player_out:players!transactions_player_out_fkey(full_name)')
          .eq('league_id', league.id).eq('season', season).order('created_at', { ascending: false }).limit(25),
        myTeam ? supabase.from('v_team_budget').select('remaining').eq('team_id', myTeam.id).eq('season', season).maybeSingle() : { data: null },
      ])
      setRoster(r.data ?? [])
      setBids(b.data ?? [])
      setRecent(t.data ?? [])
      setBudget(bu.data?.remaining ?? league.waiver_budget)
    } catch (e) { setError(e.message) }
  }, [league.id, league.waiver_budget, myTeam?.id, season])

  useEffect(() => { setCount(60) }, [q, pos, mode])
  useEffect(() => { const t = setTimeout(loadList, q ? 250 : 0); return () => clearTimeout(t) }, [loadList, q])
  useEffect(() => { loadMine() }, [loadMine])

  const nameOf = (id) => teams.find((t) => t.id === id)?.name ?? 'Team'
  const myPending = bids.filter((b) => b.team_id === myTeam?.id && b.status === 'pending')
  const results = bids.filter((b) => b.status !== 'pending' && b.status !== 'cancelled')

  const open = (p, kind) => { setActive({ ...p, kind }); setAmount('0'); setDrop('') }
  const submit = () => act.run(async () => {
    if (full && !drop) throw new Error('Your roster is full. Choose a player to drop.')
    if (active.kind === 'bid') {
      const n = Number(amount)
      if (!Number.isInteger(n) || n < 0) throw new Error('Enter a whole-number bid of 0 or more.')
      unwrap(await supabase.rpc('place_bid', { p_team: myTeam.id, p_player: active.id, p_amount: n, p_drop: drop || null }))
    } else {
      unwrap(await supabase.rpc('claim_free_agent', { p_team: myTeam.id, p_player: active.id, p_drop: drop || null }))
    }
    setActive(null)
    await Promise.all([loadList(), loadMine()])
  }, active?.kind === 'bid' ? 'Bid placed' : 'Player added')

  const cancel = (id) => act.run(async () => {
    unwrap(await supabase.rpc('cancel_bid', { p_bid: id }))
    await loadMine()
  }, 'Bid cancelled')

  const txText = (t) => {
    const inn = t.player_in?.full_name, out = t.player_out?.full_name
    if (t.kind === 'trade') return 'made a trade'
    if (t.kind === 'drop') return `dropped ${out}`
    return `added ${inn}${out ? `, dropped ${out}` : ''}${t.amount != null ? ` (bid ${t.amount})` : ''}`
  }

  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      <ActionStatus error={act.error} done={act.done} />
      <Card
        title="Players"
        subtitle={blind
          ? 'Search every NFL player, including ones on a roster. Bid in secret on any free agent, locked ones too. Bids settle Tuesday 12:00 AM ET: highest bid wins, a tie goes to the earlier bid. After that, any unlocked free agent can be added free, first come first served.'
          : 'Search every NFL player, including ones on a roster. Add any free agent who isn’t locked. Players lock at kickoff and open up Tuesday 12:00 AM ET.'}
      >
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={full ? 'out' : 'brand'}>Roster {roster.length}/{limit}</Badge>
          {blind && budget !== null && <Badge tone="gold">{league.dynasty_enabled ? 'Cap space' : 'Budget left'}: {budget}</Badge>}
        </div>
        <div className="mb-3 flex flex-wrap gap-2">
          <TextInput aria-label="Search players" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} className="!w-auto min-w-0 basis-full sm:basis-0 sm:flex-1" />
          <Select aria-label="Show" value={mode} onChange={(e) => setMode(e.target.value)} className="!w-auto">
            <option value="all">All Players</option>
            <option value="available">All Available</option>
            <option value="stats">Sort by Stats (available)</option>
          </Select>
          <Select aria-label="Position" value={pos} onChange={(e) => setPos(e.target.value)} className="!w-auto">
            <option value="">All positions</option>
            {positionsFor(league).map((p) => <option key={p} value={p}>{p}</option>)}
          </Select>
        </div>
        {list === null ? <Spinner /> : list.length === 0 ? <Empty>No players found.</Empty> : (
          <ul className="divide-y divide-line">
            {list.map((p) => (
              <li key={p.id} className="py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center">
                      <TeamLogo abbr={p.nfl_team} size={32} />
                    </div>
                    <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="truncate text-sm font-medium text-ink"><PlayerLink id={p.id} name={p.full_name} position={p.position} team={p.nfl_team} /></span>
                      <StatusPills status={p.injury_status} note={p.injury_note} />
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
                      <Badge tone={POS_TONE[p.position]}>{p.position}</Badge>
                      <span>{p.nfl_team ?? 'FA'}</span>
                      <span>{fmtPts(p.season_points)} pts</span>
                      {p.locked && <Badge tone="gold">Locked</Badge>}
                      {p.owner_team_id && <Badge tone="neutral">On {nameOf(p.owner_team_id)}</Badge>}
                    </div>
                    </div>
                  </div>
                  {myTeam && !p.owner_team_id && (
                    <div className="flex shrink-0 gap-1.5">
                      {!p.locked && (
                        <Button small disabled={act.busy} variant={active?.id === p.id && active.kind === 'add' ? 'secondary' : 'primary'}
                          onClick={() => (active?.id === p.id && active.kind === 'add' ? setActive(null) : open(p, 'add'))}>
                          {active?.id === p.id && active.kind === 'add' ? 'Close' : 'Add'}
                        </Button>
                      )}
                      {blind && (
                        <Button small variant="secondary" disabled={act.busy}
                          onClick={() => (active?.id === p.id && active.kind === 'bid' ? setActive(null) : open(p, 'bid'))}>
                          {active?.id === p.id && active.kind === 'bid' ? 'Close' : 'Bid'}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                {active?.id === p.id && (
                  <div className="mt-2 space-y-3 rounded-xl border border-brand bg-brand-soft p-3">
                    {active.kind === 'bid' && (
                      <label className="block text-sm">
                        <span className="mb-1 block font-medium">{league.dynasty_enabled ? `Your bid becomes his salary (cap space ${budget})` : `Your bid (you have ${budget})`}</span>
                        <NumInput step="1" min="0" max={league.dynasty_enabled ? league.dynasty_cap : budget ?? undefined} value={amount} onChange={setAmount} />
                      </label>
                    )}
                    {(full || drop) && (
                      <label className="block text-sm">
                        <span className="mb-1 block font-medium">{full ? 'Roster is full. Drop:' : 'Drop (optional):'}</span>
                        <Select value={drop} onChange={(e) => setDrop(e.target.value)}>
                          <option value="">{full ? 'Choose a player' : 'No one'}</option>
                          {roster.map((r) => <option key={r.player_id} value={r.player_id}>{r.players?.full_name} ({r.players?.position})</option>)}
                        </Select>
                      </label>
                    )}
                    {!full && !drop && <button type="button" className="text-xs text-brand-dark underline" onClick={() => setDrop(roster[0]?.player_id ?? '')}>Also drop a player</button>}
                    <Button small disabled={act.busy} onClick={submit}>{active.kind === 'bid' ? 'Place bid' : `Add ${p.full_name}`}</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {list && list.length >= count && (
          <div className="mt-3"><Button small variant="secondary" onClick={() => setCount((c) => c + 60)}>Show more</Button></div>
        )}
      </Card>

      {blind && myPending.length > 0 && (
        <Card title="My pending bids" subtitle="Only you can see these until they are settled.">
          <ul className="divide-y divide-line">
            {myPending.map((b) => (
              <li key={b.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span><span className="font-medium">{b.player?.full_name}</span> · bid {b.amount}{b.dropped?.full_name ? `, drop ${b.dropped.full_name}` : ''}</span>
                <Button small variant="ghost" disabled={act.busy} onClick={() => cancel(b.id)}>Cancel</Button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {blind && results.length > 0 && (
        <Card title="Settled bids" subtitle="Results from past waiver runs, visible to everyone.">
          <ul className="divide-y divide-line">
            {results.slice(0, 20).map((b) => (
              <li key={b.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{nameOf(b.team_id)}</span> bid {b.amount} on {b.player?.full_name}
                  {b.note && <span className="block text-xs text-muted">{b.note}</span>}
                </span>
                <Badge tone={b.status === 'won' ? 'alive' : 'neutral'}>{b.status === 'won' ? 'Won' : b.status === 'lost' ? 'Lost' : 'Failed'}</Badge>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Recent moves" subtitle="Adds, drops and trades around the league this season.">
        {recent.length === 0 ? <Empty>No moves yet.</Empty> : (
          <ul className="divide-y divide-line">
            {recent.map((t) => (
              <li key={t.id} className="py-2 text-sm">
                <span className="font-medium">{nameOf(t.team_id)}</span> {txText(t)}
                <span className="ml-2 text-xs text-muted">{new Date(t.created_at).toLocaleDateString()}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Stack>
  )
}
