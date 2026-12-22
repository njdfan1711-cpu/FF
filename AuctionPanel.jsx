import { useCallback, useEffect, useRef, useState } from 'react'
import { every } from '../lib/refresh'
import { supabase, unwrap } from '../lib/supabase'
import PlayerLink from './PlayerLink'
import { positionsFor } from '../lib/lineup'
import { ActionStatus, Badge, Button, Empty, Notice, NumInput, Select, Spinner, TextInput, useAction, useLeague } from '../ui'

const clock = (s) => {
  const t = Math.max(0, Math.ceil(s))
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}

/** The auction draft room: the player on the block, bidding, and every team's budget. */
export default function AuctionPanel({ season, status, getNow, onChange }) {
  const { league, teams, myTeam, isCommissioner } = useLeague()
  const [st, setSt] = useState(undefined)
  const [budgets, setBudgets] = useState([])
  const [nominee, setNominee] = useState(null)
  const [history, setHistory] = useState([])
  const [now, setNow] = useState(Date.now())
  const [custom, setCustom] = useState('')
  const [q, setQ] = useState('')
  const [pos, setPos] = useState('')
  const [open, setOpen] = useState('')
  const [list, setList] = useState(null)
  const act = useAction()
  const polled = useRef('')

  const teamName = useCallback((id) => teams.find((t) => t.id === id)?.name ?? 'Team', [teams])

  const load = useCallback(async () => {
    const [s, b] = await Promise.all([
      supabase.from('auction_state').select('*').eq('league_id', league.id).eq('season', season).maybeSingle(),
      supabase.rpc('auction_budgets', { p_league: league.id, p_season: season }),
    ])
    const state = s.data ?? null
    setSt(state)
    setBudgets(b.data ?? [])
    if (state?.nominee_player_id) {
      const [p, h] = await Promise.all([
        supabase.from('players').select('id, full_name, position, nfl_team').eq('id', state.nominee_player_id).maybeSingle(),
        supabase.from('auction_bids').select('team_id, amount, created_at').eq('league_id', league.id).eq('season', season)
          .eq('player_id', state.nominee_player_id).order('created_at', { ascending: false }).limit(5),
      ])
      setNominee(p.data ?? null)
      setHistory(h.data ?? [])
    } else {
      setNominee(null)
      setHistory([])
    }
  }, [league.id, season])

  useEffect(() => {
    load()
    const ch = supabase.channel(`auction-${league.id}-${season}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'auction_state', filter: `league_id=eq.${league.id}` }, load)
      .subscribe()
    const stop = every(load, 3000)
    return () => { stop(); supabase.removeChannel(ch) }
  }, [league.id, season, load])

  useEffect(() => {
    const iv = setInterval(() => setNow(getNow ? getNow() : Date.now()), 250)
    return () => clearInterval(iv)
  }, [getNow])

  const endsAt = st?.nominee_player_id ? st?.bid_ends_at : st?.nomination_ends_at
  const remaining = endsAt ? (new Date(endsAt).getTime() - now) / 1000 : null
  const paused = status === 'paused'

  // when a clock reaches zero, ask the server to settle it right away (the 10-second timer is only the backup)
  useEffect(() => {
    if (!endsAt || paused || remaining === null || remaining > 0) return
    if (polled.current === endsAt) return
    polled.current = endsAt
    supabase.rpc('auction_poll', { p_league: league.id, p_season: season }).then(() => { load(); onChange?.() })
  }, [remaining, endsAt, paused, league.id, season, load, onChange])

  const mine = budgets.find((b) => b.team_id === myTeam?.id)
  const nominator = st?.nominating_team_id
  const myNomination = status === 'in_progress' && !st?.nominee_player_id && nominator && (nominator === myTeam?.id || isCommissioner)
  const iHaveHigh = st?.bidder_team_id && st.bidder_team_id === myTeam?.id
  const maxBid = mine?.max_bid ?? 0
  const minBid = league.auction_min_bid ?? 1

  useEffect(() => {
    if (!myNomination) return undefined
    let alive = true
    const t = setTimeout(async () => {
      const { data } = await supabase.rpc('available_players', { p_league: league.id, p_season: season, p_q: q.trim() || null, p_pos: pos || null, p_limit: 25 })
      if (alive) setList(data ?? [])
    }, q ? 250 : 0)
    return () => { alive = false; clearTimeout(t) }
  }, [myNomination, q, pos, league.id, season])

  const run = (fn, args, msg) => act.run(async () => {
    unwrap(await supabase.rpc(fn, { p_league: league.id, p_season: season, ...args }))
    await load()
    onChange?.()
  }, msg)

  const bid = (amount) => {
    if (!Number.isInteger(amount)) { act.setError('Enter a whole number.'); return }
    run('auction_bid', { p_amount: amount }, `Bid of $${amount} placed`)
    setCustom('')
  }

  if (st === undefined) return <Spinner />
  if (!st) return <Empty>The auction has not started.</Empty>

  const cur = st.current_bid ?? 0
  const quick = [1, 5, 10].map((d) => cur + d).filter((v) => v <= maxBid)
  const sorted = [...budgets].sort((a, b) => b.max_bid - a.max_bid)

  return (
    <div className="space-y-4">
      <ActionStatus error={act.error} done={act.done} />

      {st.nominee_player_id && nominee ? (
        <div className={`rounded-xl border p-4 ${iHaveHigh ? 'border-brand bg-brand-soft' : 'border-line bg-mist'}`}>
          <div className="text-xs uppercase tracking-wide text-muted">Up for bid</div>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <div className="font-display text-2xl tracking-wide text-ink">
                <PlayerLink id={nominee.id} name={nominee.full_name} position={nominee.position} team={nominee.nfl_team} />
              </div>
              <div className="mt-0.5 flex items-center gap-2 text-sm text-muted">
                <Badge tone="brand">{nominee.position}</Badge><span>{nominee.nfl_team ?? 'FA'}</span>
              </div>
            </div>
            <div className="text-right">
              <div className="font-display text-4xl tabular-nums text-ink" aria-label="Current bid">${cur}</div>
              <div className="text-xs text-muted">{teamName(st.bidder_team_id)}{iHaveHigh ? ' (you)' : ''}</div>
            </div>
          </div>
          {remaining !== null && (
            <div className={`mt-2 font-display text-3xl tabular-nums ${remaining <= 5 ? 'text-out' : 'text-ink'}`} aria-label="Time left">
              {paused ? 'Paused' : clock(remaining)}
            </div>
          )}
          {myTeam && status === 'in_progress' && (
            <div className="mt-3 space-y-2">
              {iHaveHigh ? (
                <p className="text-sm font-medium text-brand-dark">You have the high bid.</p>
              ) : maxBid <= cur ? (
                <p className="text-sm text-muted">{mine?.open_slots ? `Your most is $${maxBid}, so you cannot outbid this.` : 'Your roster is full.'}</p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2">
                    {quick.map((v) => (
                      <Button key={v} small disabled={act.busy} onClick={() => bid(v)}>${v}</Button>
                    ))}
                  </div>
                  <div className="flex items-end gap-2">
                    <div className="w-28"><NumInput step="1" min={cur + 1} max={maxBid} value={custom} onChange={setCustom} aria-label="Your bid" /></div>
                    <Button small variant="secondary" disabled={act.busy || !custom} onClick={() => bid(Number(custom))}>Bid</Button>
                  </div>
                  <p className="text-xs text-muted">You can bid up to ${maxBid}. The rest of your budget is held back to fill your other roster spots.</p>
                </>
              )}
            </div>
          )}
          {history.length > 0 && (
            <ul className="mt-3 space-y-0.5 text-xs text-muted">
              {history.map((h, i) => <li key={i}>${h.amount} · {teamName(h.team_id)}</li>)}
            </ul>
          )}
          {isCommissioner && status === 'in_progress' && (
            <div className="mt-3">
              <Button small variant="ghost" disabled={act.busy} onClick={() => {
                if (window.confirm('Take this player off the block without awarding him?')) run('auction_cancel_nomination', {}, 'Nomination cancelled')
              }}>Cancel this nomination</Button>
            </div>
          )}
        </div>
      ) : status === 'complete' ? (
        <Notice tone="success">The auction is complete. Final budgets are below.</Notice>
      ) : (
        <div className="rounded-xl border border-line bg-mist p-4">
          <div className="text-xs uppercase tracking-wide text-muted">{paused ? 'Draft paused' : 'Nominating'}</div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="font-display text-2xl tracking-wide text-ink">
              {teamName(nominator)}{nominator === myTeam?.id ? ' (you)' : ''}
            </div>
            {remaining !== null && !paused && (
              <div className={`font-display text-3xl tabular-nums ${remaining <= 10 ? 'text-out' : 'text-ink'}`} aria-label="Time to nominate">{clock(remaining)}</div>
            )}
          </div>
          {myNomination ? (
            <div className="mt-3 space-y-3">
              <p className="text-sm text-muted">
                {nominator === myTeam?.id ? 'It is your turn. Pick a player to put up for bid.' : 'You are nominating for the team whose turn it is.'}
                {league.auction_nomination_seconds > 0 ? ' If the time runs out, the best available player is put up at the minimum bid.' : ''}
              </p>
              <div className="flex flex-wrap items-end gap-2">
                <TextInput aria-label="Search players" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} className="!w-auto min-w-0 flex-1" />
                <Select aria-label="Position" value={pos} onChange={(e) => setPos(e.target.value)} className="!w-auto">
                  <option value="">All positions</option>
                  {positionsFor(league).map((p) => <option key={p} value={p}>{p}</option>)}
                </Select>
                <div className="w-24"><NumInput step="1" min={minBid} value={open} onChange={setOpen} aria-label="Opening bid" placeholder={`$${minBid}`} /></div>
              </div>
              {list === null ? <Spinner /> : list.length === 0 ? <Empty>No players found.</Empty> : (
                <ul className="divide-y divide-line">
                  {list.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-2 py-2">
                      <div className="min-w-0 text-sm">
                        <div className="truncate font-medium text-ink">{p.full_name}</div>
                        <div className="text-xs text-muted">{p.position} · {p.nfl_team ?? 'FA'}{p.adp != null ? ` · ADP ${Number(p.adp).toFixed(1)}` : ''}</div>
                      </div>
                      <Button small disabled={act.busy} onClick={() => run('auction_nominate', { p_player: p.id, p_amount: open ? Number(open) : null }, `${p.full_name} is up for bid`)}>Nominate</Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            !paused && <p className="mt-2 text-sm text-muted">Waiting for the nomination.</p>
          )}
        </div>
      )}

      <div>
        <h3 className="mb-2 font-display text-lg tracking-wide text-ink">Budgets</h3>
        <div className="overflow-x-auto">
          <table className="w-full min-w-max text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="py-1 pr-3 font-medium">Team</th>
                <th className="px-2 py-1 text-right font-medium">Left</th>
                <th className="px-2 py-1 text-right font-medium">Spots</th>
                <th className="px-2 py-1 text-right font-medium">Max bid</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((b) => (
                <tr key={b.team_id} className={`border-t border-line ${b.team_id === myTeam?.id ? 'bg-brand-soft' : ''}`}>
                  <td className="py-1.5 pr-3">
                    {teamName(b.team_id)}
                    {b.team_id === nominator && status !== 'complete' && <span className="ml-2"><Badge tone="gold">Nominating</Badge></span>}
                  </td>
                  <td className="px-2 text-right tabular-nums">${b.budget - b.spent}</td>
                  <td className="px-2 text-right tabular-nums">{b.open_slots}</td>
                  <td className="px-2 text-right tabular-nums">${b.max_bid}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-muted">Spots is the number of roster spots still to fill. Max bid keeps {`$${minBid}`} for each of the other spots.</p>
      </div>
    </div>
  )
}
