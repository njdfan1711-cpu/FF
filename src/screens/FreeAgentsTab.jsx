import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Notice, NumInput, Select, Spinner, Stack, TextInput, useAction, useLeague } from '../ui'
import { fmtPts, positionsFor } from '../lib/lineup'

const POS_TONE = { QB: 'brand', RB: 'alive', WR: 'gold', TE: 'out', K: 'neutral', DEF: 'neutral', DL: 'neutral', LB: 'neutral', DB: 'neutral' }

export default function FreeAgentsTab() {
  const { league, teams, myTeam } = useLeague()
  const season = league.current_season
  const blind = !!league.waiver_blind_bid
  const [q, setQ] = useState('')
  const [pos, setPos] = useState('')
  const [list, setList] = useState(null)
  const [roster, setRoster] = useState([])
  const [bids, setBids] = useState([])
  const [recent, setRecent] = useState([])
  const [budget, setBudget] = useState(null)
  const [active, setActive] = useState(null) // player being added / bid on
  const [amount, setAmount] = useState('0')
  const [drop, setDrop] = useState('')
  const [error, setError] = useState('')
  const act = useAction()
  const limit = Object.values(league.roster_slots ?? {}).reduce((s, n) => s + Number(n), 0)
  const full = roster.length >= limit

  const loadList = useCallback(async () => {
    try {
      setList(unwrap(await supabase.rpc('free_agent_list', { p_league: league.id, p_q: q.trim() || null, p_pos: pos || null, p_limit: 60 })))
      setError('')
    } catch (e) { setError(e.message); setList((l) => l ?? []) }
  }, [league.id, q, pos])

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

  useEffect(() => { const t = setTimeout(loadList, q ? 250 : 0); return () => clearTimeout(t) }, [loadList, q])
  useEffect(() => { loadMine() }, [loadMine])

  const nameOf = (id) => teams.find((t) => t.id === id)?.name ?? 'Team'
  const myPending = bids.filter((b) => b.team_id === myTeam?.id && b.status === 'pending')
  const results = bids.filter((b) => b.status !== 'pending' && b.status !== 'cancelled')

  const open = (p) => { setActive(p); setAmount('0'); setDrop('') }
  const submit = () => act.run(async () => {
    if (full && !drop) throw new Error('Your roster is full. Choose a player to drop.')
    if (blind) {
      const n = Number(amount)
      if (!Number.isInteger(n) || n < 0) throw new Error('Enter a whole-number bid of 0 or more.')
      unwrap(await supabase.rpc('place_bid', { p_team: myTeam.id, p_player: active.id, p_amount: n, p_drop: drop || null }))
    } else {
      unwrap(await supabase.rpc('claim_free_agent', { p_team: myTeam.id, p_player: active.id, p_drop: drop || null }))
    }
    setActive(null)
    await Promise.all([loadList(), loadMine()])
  }, blind ? 'Bid placed' : 'Player added')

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
        title="Free agents"
        subtitle={blind
          ? 'Blind bids. Everyone bids in secret, and bids are settled Tuesday at 12:00 AM Eastern: highest bid wins, a tie goes to the earlier bid.'
          : 'First come, first served. Add a free agent right away. Locked players (game started) open up again Tuesday at 12:00 AM Eastern.'}
      >
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={full ? 'out' : 'brand'}>Roster {roster.length}/{limit}</Badge>
          {blind && budget !== null && <Badge tone="gold">Budget left: {budget}</Badge>}
        </div>
        <div className="mb-3 flex flex-wrap gap-2">
          <TextInput aria-label="Search players" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} className="!w-auto min-w-0 flex-1" />
          <Select aria-label="Position" value={pos} onChange={(e) => setPos(e.target.value)} className="!w-auto">
            <option value="">All positions</option>
            {positionsFor(league).map((p) => <option key={p} value={p}>{p}</option>)}
          </Select>
        </div>
        {list === null ? <Spinner /> : list.length === 0 ? <Empty>No free agents found.</Empty> : (
          <ul className="divide-y divide-line">
            {list.map((p) => (
              <li key={p.id} className="py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-ink">{p.full_name}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
                      <Badge tone={POS_TONE[p.position]}>{p.position}</Badge>
                      <span>{p.nfl_team ?? 'FA'}</span>
                      <span>{fmtPts(p.season_points)} pts</span>
                      {p.locked && <Badge tone="gold">Locked</Badge>}
                    </div>
                  </div>
                  {myTeam && (
                    <Button small disabled={p.locked || act.busy} onClick={() => (active?.id === p.id ? setActive(null) : open(p))}>
                      {active?.id === p.id ? 'Close' : blind ? 'Bid' : 'Add'}
                    </Button>
                  )}
                </div>
                {active?.id === p.id && (
                  <div className="mt-2 space-y-3 rounded-xl border border-brand bg-brand-soft p-3">
                    {blind && (
                      <label className="block text-sm">
                        <span className="mb-1 block font-medium">Your bid (you have {budget})</span>
                        <NumInput step="1" min="0" max={budget ?? undefined} value={amount} onChange={setAmount} />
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
                    <Button small disabled={act.busy} onClick={submit}>{blind ? 'Place bid' : `Add ${p.full_name}`}</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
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
