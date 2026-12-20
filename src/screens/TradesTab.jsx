import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Notice, Select, Spinner, Stack, TextInput, useAction, useLeague } from '../ui'
import { rosterLimit } from '../lib/lineup'

const STATUS = {
  pending_partner: ['Waiting for the other GM', 'gold'],
  pending_commissioner: ['Waiting for the commissioner', 'brand'],
  approved: ['Approved', 'alive'],
  declined: ['Declined', 'neutral'],
  rejected: ['Rejected by commissioner', 'out'],
  cancelled: ['Cancelled', 'neutral'],
  expired: ['Expired', 'neutral'],
  countered: ['Countered', 'gold'],
}

// Colored action pills: green = yes, red = no, yellow = counter
const PILL = {
  green: 'bg-alive text-white hover:brightness-95',
  red: 'bg-out text-white hover:brightness-95',
  yellow: 'bg-amber-400 text-ink hover:bg-amber-300',
}
function Pill({ tone, ...props }) {
  return <button type="button" {...props} className={`rounded-full px-4 py-1.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${PILL[tone]}`} />
}

export default function TradesTab() {
  const { league, teams, myTeam, isCommissioner, refreshAlerts } = useLeague()
  const [ds, setDs] = useState(null)
  const [rosters, setRosters] = useState(null)
  const [owned, setOwned] = useState([])
  const [trades, setTrades] = useState(null)
  const [partner, setPartner] = useState('')
  const [give, setGive] = useState(new Set())
  const [get, setGet] = useState(new Set())
  const [note, setNote] = useState('')
  const [building, setBuilding] = useState(false)
  const [counterOf, setCounterOf] = useState(null) // the offer being countered, or null
  const [error, setError] = useState('')
  const act = useAction()

  const maxPicks = league.max_picks_per_team ?? 16
  const limit = rosterLimit(league)
  const nameOf = (id) => teams.find((t) => t.id === id)?.name ?? 'Team'
  const deadline = league.trade_deadline ? new Date(league.trade_deadline) : null
  const closed = !!deadline && Date.now() > deadline.getTime()
  const deadlineText = deadline ? deadline.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }) : ''

  const load = useCallback(async () => {
    try {
      await supabase.rpc('expire_stale_trades') // closes any trade that ran out of time before we list them
      const season = unwrap(await supabase.rpc('upcoming_draft_season', { p_league: league.id }))
      const [r, po, tr] = await Promise.all([
        supabase.from('roster_entries').select('team_id, player_id, players(full_name, position, nfl_team)').eq('league_id', league.id).eq('active', true),
        supabase.from('pick_ownership').select('round, original_team_id, owner_team_id').eq('league_id', league.id).eq('season', season),
        supabase.from('trades').select('*, trade_items(*, player:players(full_name, position))').eq('league_id', league.id).order('created_at', { ascending: false }).limit(60),
      ])
      setDs(season)
      setRosters(unwrap(r))
      setOwned(unwrap(po))
      setTrades(unwrap(tr))
      setError('')
    } catch (e) { setError(e.message); setTrades((t) => t ?? []); setRosters((r) => r ?? []) }
  }, [league.id])

  useEffect(() => { load() }, [load])
  useEffect(() => { const iv = setInterval(load, 20000); return () => clearInterval(iv) }, [load])

  const playersOf = useCallback((tid) => (rosters ?? []).filter((r) => r.team_id === tid), [rosters])
  const picksOf = useCallback((tid) => {
    const override = new Map(owned.map((o) => [`${o.round}:${o.original_team_id}`, o.owner_team_id]))
    const out = []
    for (let round = 1; round <= league.draft_rounds; round += 1) {
      for (const t of teams) {
        if ((override.get(`${round}:${t.id}`) ?? t.id) === tid) out.push({ round, original: t.id })
      }
    }
    return out
  }, [owned, teams, league.draft_rounds])

  const myPlayers = myTeam ? playersOf(myTeam.id) : []
  const theirPlayers = partner ? playersOf(partner) : []
  const myPicks = myTeam ? picksOf(myTeam.id) : []
  const theirPicks = partner ? picksOf(partner) : []
  const pk = (p) => `k:${p.round}:${p.original}`
  const toggle = (set, setter, key) => setter((s) => { const n = new Set(s); n.has(key) ? n.delete(key) : n.add(key); return n })

  const counts = useMemo(() => {
    const gp = [...give].filter((k) => k.startsWith('p:')).length, gk = give.size - gp
    const rp = [...get].filter((k) => k.startsWith('p:')).length, rk = get.size - rp
    return {
      meRoster: myPlayers.length - gp + rp, themRoster: theirPlayers.length - rp + gp,
      mePicks: myPicks.length - gk + rk, themPicks: theirPicks.length - rk + gk,
    }
  }, [give, get, myPlayers.length, theirPlayers.length, myPicks.length, theirPicks.length])
  const problems = []
  if (partner) {
    if (counts.meRoster > limit) problems.push(`You would have ${counts.meRoster} players (limit ${limit}).`)
    if (counts.themRoster > limit) problems.push(`${nameOf(partner)} would have ${counts.themRoster} players (limit ${limit}).`)
    if (counts.mePicks > maxPicks) problems.push(`You would hold ${counts.mePicks} draft picks (limit ${maxPicks}).`)
    if (counts.themPicks > maxPicks) problems.push(`${nameOf(partner)} would hold ${counts.themPicks} draft picks (limit ${maxPicks}).`)
  }

  const items = () => [
    ...[...give].map((k) => k.startsWith('p:') ? { from: myTeam.id, kind: 'player', player_id: k.slice(2) } : { from: myTeam.id, kind: 'pick', round: Number(k.split(':')[1]), original: k.split(':')[2] }),
    ...[...get].map((k) => k.startsWith('p:') ? { from: partner, kind: 'player', player_id: k.slice(2) } : { from: partner, kind: 'pick', round: Number(k.split(':')[1]), original: k.split(':')[2] }),
  ]
  const closeBuilder = () => { setBuilding(false); setCounterOf(null); setGive(new Set()); setGet(new Set()); setNote(''); setPartner('') }
  const propose = () => act.run(async () => {
    if (!partner) throw new Error('Choose a team to trade with.')
    if (counterOf) {
      unwrap(await supabase.rpc('counter_trade', { p_trade: counterOf.id, p_items: items(), p_note: note }))
    } else {
      unwrap(await supabase.rpc('propose_trade', { p_proposer: myTeam.id, p_partner: partner, p_items: items(), p_note: note }))
    }
    closeBuilder()
    await load()
    refreshAlerts?.()
  }, counterOf ? 'Counter-offer sent' : 'Trade offered')

  // Counter: open the builder pre-filled with the offer, with me as the one proposing
  const startCounter = (t) => {
    const key = (i) => (i.kind === 'player' ? `p:${i.player_id}` : `k:${i.pick_round}:${i.pick_original_team_id}`)
    setCounterOf(t)
    setPartner(t.proposer_team_id)
    setGive(new Set(t.trade_items.filter((i) => i.from_team_id === myTeam.id).map(key)))
    setGet(new Set(t.trade_items.filter((i) => i.from_team_id === t.proposer_team_id).map(key)))
    setNote('')
    setBuilding(true)
    act.setError?.(''); act.setDone?.('')
  }

  const call = (fn, args, msg) => act.run(async () => { unwrap(await supabase.rpc(fn, args)); await load(); refreshAlerts?.() }, msg)

  if (trades === null || rosters === null) return <Spinner />

  const describe = (t) => {
    const side = (teamId) => t.trade_items.filter((i) => i.from_team_id === teamId).map((i) =>
      i.kind === 'player' ? `${i.player?.full_name} (${i.player?.position})`
        : `${i.pick_season} round ${i.pick_round} pick${i.pick_original_team_id !== teamId ? ` (from ${nameOf(i.pick_original_team_id)})` : ''}`)
    return [[t.proposer_team_id, side(t.proposer_team_id)], [t.partner_team_id, side(t.partner_team_id)]]
  }

  const needsMe = (t) => (t.status === 'pending_partner' && t.partner_team_id === myTeam?.id) || (t.status === 'pending_commissioner' && isCommissioner)
  const open = trades.filter((t) => t.status === 'pending_partner' || t.status === 'pending_commissioner')
  const history = trades.filter((t) => !open.includes(t)).slice(0, 15)

  const tradeCard = (t) => (
    <li key={t.id} className="rounded-xl border border-line p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">{nameOf(t.proposer_team_id)} <span className="text-muted">and</span> {nameOf(t.partner_team_id)}</span>
        <Badge tone={STATUS[t.status][1]}>{STATUS[t.status][0]}</Badge>
      </div>
      <div className="grid gap-2 text-sm sm:grid-cols-2">
        {describe(t).map(([id, list]) => (
          <div key={id} className="rounded-lg bg-mist p-2">
            <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">{nameOf(id)} sends</div>
            {list.length ? list.map((x, i) => <div key={i}>{x}</div>) : <div className="text-muted">Nothing</div>}
          </div>
        ))}
      </div>
      {t.countered_from && <p className="mt-2 text-xs font-medium text-gold">Counter-offer to an earlier trade</p>}
      {t.note && <p className="mt-2 text-sm text-muted">“{t.note}”</p>}
      {t.commissioner_note && <p className="mt-1 text-xs text-muted">{t.status === 'expired' ? '' : 'Commissioner: '}{t.commissioner_note}</p>}
      {open.includes(t) && t.expires_at && (
        <p className="mt-1 text-xs text-muted">
          {t.status === 'pending_partner' ? 'The other GM has until' : 'The commissioner has until'} {new Date(t.expires_at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} to answer, then this trade is cancelled automatically.
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {t.status === 'pending_partner' && t.partner_team_id === myTeam?.id && (
          <>
            <Pill tone="green" disabled={act.busy} onClick={() => call('respond_trade', { p_trade: t.id, p_accept: true }, 'Accepted. It now needs the commissioner’s approval.')}>Accept</Pill>
            <Pill tone="red" disabled={act.busy} onClick={() => call('respond_trade', { p_trade: t.id, p_accept: false }, 'Trade declined')}>Decline</Pill>
            <Pill tone="yellow" disabled={act.busy || closed} title={closed ? 'The trade deadline has passed' : undefined} onClick={() => startCounter(t)}>Counter</Pill>
          </>
        )}
        {t.status === 'pending_commissioner' && isCommissioner && (
          <>
            <Pill tone="green" disabled={act.busy} onClick={() => call('decide_trade', { p_trade: t.id, p_approve: true, p_note: null }, 'Trade approved and completed')}>Approve</Pill>
            <Pill tone="red" disabled={act.busy} onClick={() => {
              const n = window.prompt('Reason (optional):')
              if (n !== null) call('decide_trade', { p_trade: t.id, p_approve: false, p_note: n }, 'Trade rejected')
            }}>Reject</Pill>
          </>
        )}
        {open.includes(t) && (t.proposer_team_id === myTeam?.id || isCommissioner) && (
          <Button small variant="ghost" disabled={act.busy} onClick={() => call('cancel_trade', { p_trade: t.id }, 'Trade cancelled')}>Cancel trade</Button>
        )}
      </div>
    </li>
  )

  const picker = (title, ownerId, players, picks, set, setter) => (
    <div className="min-w-0 rounded-xl border border-line p-3">
      <div className="mb-2 font-display text-base tracking-wide">{title}</div>
      <div className="max-h-64 space-y-1 overflow-y-auto text-sm">
        {players.map((r) => (
          <label key={r.player_id} className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={set.has(`p:${r.player_id}`)} onChange={() => toggle(set, setter, `p:${r.player_id}`)} />
            <span className="truncate">{r.players?.full_name} <span className="text-xs text-muted">{r.players?.position} · {r.players?.nfl_team ?? 'FA'}</span></span>
          </label>
        ))}
        {picks.length > 0 && <div className="pt-2 text-xs font-medium uppercase tracking-wide text-muted">{ds} draft picks</div>}
        {picks.map((p) => (
          <label key={pk(p)} className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={set.has(pk(p))} onChange={() => toggle(set, setter, pk(p))} />
            <span>Round {p.round}{p.original !== ownerId ? <span className="text-xs text-muted"> (from {nameOf(p.original)})</span> : null}</span>
          </label>
        ))}
      </div>
    </div>
  )

  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      <ActionStatus error={act.error} done={act.done} />
      <Card
        title="Trades"
        subtitle={`Both GMs must agree, then the commissioner approves. Rosters can't go over ${limit} players and no team can hold more than ${maxPicks} picks in the ${ds} draft.`}
        action={myTeam && !building && !closed && <Button small className="whitespace-nowrap" onClick={() => setBuilding(true)}>Propose a trade</Button>}
      >
        {deadline && (
          <div className="mb-3">
            <Notice tone={closed ? 'warn' : 'info'}>
              {closed
                ? `The trade deadline passed on ${deadlineText}. New trades can’t be proposed. Offers already made can still be answered.`
                : `Trade deadline: ${deadlineText}. After that, no new trades can be proposed.`}
            </Notice>
          </div>
        )}
        {building && myTeam && (
          <div className="space-y-3">
            {counterOf && <Notice tone="info">Countering {nameOf(counterOf.proposer_team_id)}’s offer. Change what each side sends, then send it back. Their original offer is closed as “Countered”.</Notice>}
            <Select aria-label="Trade partner" value={partner} disabled={!!counterOf} onChange={(e) => { setPartner(e.target.value); setGet(new Set()) }}>
              <option value="">Trade with…</option>
              {teams.filter((t) => t.id !== myTeam.id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
            {partner && (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  {picker('You send', myTeam.id, myPlayers, myPicks, give, setGive)}
                  {picker(`${nameOf(partner)} sends`, partner, theirPlayers, theirPicks, get, setGet)}
                </div>
                <p className="text-xs text-muted">
                  After this trade: you {counts.meRoster}/{limit} players, {counts.mePicks} picks · {nameOf(partner)} {counts.themRoster}/{limit} players, {counts.themPicks} picks.
                </p>
                {problems.map((p) => <Notice key={p} tone="warn">{p}</Notice>)}
                <TextInput aria-label="Message" placeholder="Message (optional)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
              </>
            )}
            <div className="flex gap-2">
              <Button disabled={act.busy || !partner || give.size + get.size === 0 || problems.length > 0} onClick={propose}>{counterOf ? 'Send counter-offer' : 'Send offer'}</Button>
              <Button variant="ghost" onClick={closeBuilder}>{counterOf ? 'Cancel counter' : 'Close'}</Button>
            </div>
          </div>
        )}
        {!building && (open.length === 0 ? <Empty>No open trades.</Empty> : (
          <ul className="space-y-3">
            {[...open.filter(needsMe), ...open.filter((t) => !needsMe(t))].map(tradeCard)}
          </ul>
        ))}
      </Card>
      {history.length > 0 && (
        <Card title="Past trades"><ul className="space-y-3">{history.map(tradeCard)}</ul></Card>
      )}
    </Stack>
  )
}
