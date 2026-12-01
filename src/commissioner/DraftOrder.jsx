import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Notice, Select, Spinner, Stack, useAction, useLeague } from '../ui'
import { ArrowDown, ArrowUp } from 'lucide-react'

export default function DraftOrder() {
  const { league, teams } = useLeague()
  const [season, setSeason] = useState(league.current_season)
  const [order, setOrder] = useState(null)   // array of team ids, as shown on screen
  const [saved, setSaved] = useState([])     // array of team ids, as stored
  const [picks, setPicks] = useState([])
  const act = useAction()

  const teamName = (id) => teams.find((t) => t.id === id)?.name ?? 'Team'

  const load = useCallback(async () => {
    try {
      const [o, p] = await Promise.all([
        supabase.from('draft_order').select('team_id, position').eq('league_id', league.id).eq('season', season).order('position'),
        supabase.from('draft_picks').select('id, round, pick_in_round, overall, team_id, is_keeper, player_id, players(full_name)')
          .eq('league_id', league.id).eq('season', season),
      ])
      const stored = unwrap(o).map((r) => r.team_id)
      const missing = teams.map((t) => t.id).filter((id) => !stored.includes(id))
      setSaved(stored)
      setOrder([...stored, ...missing])
      setPicks(unwrap(p))
    } catch (e) {
      act.setError(e.message)
      setOrder((prev) => prev ?? teams.map((t) => t.id))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [league.id, season, teams])

  useEffect(() => { setOrder(null); load() }, [load])

  if (!order) return <Spinner />

  const dirty = order.length !== saved.length || order.some((id, i) => id !== saved[i])
  const boardBuilt = picks.some((p) => p.overall != null)
  const keeperPicks = picks.filter((p) => p.is_keeper).sort((a, b) => a.round - b.round)
  const started = picks.some((p) => !p.is_keeper && p.player_id)

  const move = (i, d) => {
    const j = i + d
    if (j < 0 || j >= order.length) return
    const next = [...order]
    ;[next[i], next[j]] = [next[j], next[i]]
    setOrder(next)
  }

  const saveOrder = () => act.run(async () => {
    unwrap(await supabase.rpc('set_draft_order', { p_league: league.id, p_season: season, p_team_ids: order }))
    await load()
  }, 'Draft order saved')

  const randomize = () => {
    if (saved.length && !window.confirm('Replace the current draft order with a random one?')) return
    act.run(async () => {
      unwrap(await supabase.rpc('randomize_draft_order', { p_league: league.id, p_season: season }))
      await load()
    }, 'Draft order randomized and saved')
  }

  const build = () => {
    if (boardBuilt && !window.confirm('Rebuild the draft board? Empty pick slots are recreated; keeper spots are kept.')) return
    act.run(async () => {
      const n = unwrap(await supabase.rpc('generate_draft_board', { p_league: league.id, p_season: season }))
      await load()
      return n
    }, 'Draft board built')
  }


  return (
    <Stack>
      <Card
        title="Draft order"
        subtitle={`${league.draft_rounds} rounds, ${league.draft_type === 'snake' ? 'snake' : 'linear'}`}
        action={
          <Select aria-label="Season" value={season} onChange={(e) => setSeason(Number(e.target.value))} className="!w-auto">
            <option value={league.current_season}>{league.current_season}</option>
            <option value={league.current_season + 1}>{league.current_season + 1}</option>
          </Select>
        }
      >
        <ol className="divide-y divide-line">
          {order.map((id, i) => (
            <li key={id} className="flex items-center gap-3 py-2">
              <span className="w-7 text-center font-display text-lg text-brand-dark">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate font-medium">{teamName(id)}</span>
              <Button variant="secondary" small aria-label={`Move ${teamName(id)} up`} onClick={() => move(i, -1)} disabled={i === 0}>
                <ArrowUp size={16} />
              </Button>
              <Button variant="secondary" small aria-label={`Move ${teamName(id)} down`} onClick={() => move(i, 1)} disabled={i === order.length - 1}>
                <ArrowDown size={16} />
              </Button>
            </li>
          ))}
        </ol>

        <div className="mt-4 space-y-3">
          {dirty && <Notice tone="warn">You have unsaved changes to the order.</Notice>}
          <ActionStatus error={act.error} done={act.done} />
          <div className="flex flex-wrap gap-2">
            <Button onClick={saveOrder} disabled={act.busy || !dirty}>Save order</Button>
            <Button variant="secondary" onClick={randomize} disabled={act.busy}>Randomize</Button>
          </div>
        </div>
      </Card>

      <Card title="Draft board" subtitle="Creates every pick slot in order, with keepers placed in the round they cost.">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Badge tone={boardBuilt ? 'alive' : 'neutral'}>{boardBuilt ? `${picks.length} picks on the board` : 'Not built yet'}</Badge>
          {started && <Badge tone="gold">Draft in progress</Badge>}
        </div>
        {league.draft_rounds > 1 && saved.length > 0 && (
          <p className="mb-3 text-sm text-muted">
            Round 1: {saved.map(teamName).join(', ')}.<br />
            Round 2: {(league.draft_type === 'snake' ? [...saved].reverse() : saved).map(teamName).join(', ')}.
          </p>
        )}
        {keeperPicks.length > 0 && (
          <div className="mb-3 text-sm">
            <div className="mb-1 font-medium">Keepers on the board</div>
            <ul className="space-y-0.5 text-muted">
              {keeperPicks.map((k) => (
                <li key={k.id}>Round {k.round}: {teamName(k.team_id)} keeps {k.players?.full_name}</li>
              ))}
            </ul>
          </div>
        )}
        <Button onClick={build} disabled={act.busy || dirty || saved.length === 0 || started}>
          {boardBuilt ? 'Rebuild draft board' : 'Build draft board'}
        </Button>
        {(dirty || saved.length === 0) && <p className="mt-2 text-xs text-muted">Save the draft order first.</p>}
      </Card>
    </Stack>
  )
}
