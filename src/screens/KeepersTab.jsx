import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Notice, Spinner, Stack, useAction, useLeague } from '../ui'

export default function KeepersTab() {
  const { league, myTeam, isCommissioner } = useLeague()
  const season = league.current_season + 1
  const [cands, setCands] = useState(null)
  const [sels, setSels] = useState([])
  const act = useAction()

  const load = useCallback(async () => {
    try {
      const [c, s] = await Promise.all([
        myTeam
          ? supabase.from('v_keeper_candidates').select('*').eq('team_id', myTeam.id)
              .order('draft_round', { ascending: true, nullsFirst: false })
          : Promise.resolve({ data: [], error: null }),
        supabase.from('keeper_selections')
          .select('id, team_id, roster_entry_id, keeper_round, players(full_name, position), teams(name)')
          .eq('league_id', league.id).eq('season', season),
      ])
      setCands(unwrap(c))
      setSels(unwrap(s))
    } catch (e) {
      act.setError(e.message)
      setCands((prev) => prev ?? [])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [league.id, myTeam?.id, season])

  useEffect(() => { load() }, [load])

  if (cands === null) return <Spinner />

  const mine = sels.filter((s) => s.team_id === myTeam?.id)
  const selectedBy = new Map(mine.map((s) => [s.roster_entry_id, s]))
  const deadlinePassed = league.keeper_deadline && new Date() > new Date(league.keeper_deadline)
  const windowOpen = league.keepers_enabled && league.keeper_selection_open && !deadlinePassed
  const canAct = windowOpen || isCommissioner
  const atLimit = mine.length >= league.max_keepers

  const keep = (c) => act.run(async () => {
    unwrap(await supabase.from('keeper_selections').insert({
      league_id: league.id, season, team_id: myTeam.id, roster_entry_id: c.roster_entry_id,
    }))
    await load()
  }, `${c.full_name} kept for round ${c.cost_round}`)

  const unkeep = (sel, c) => act.run(async () => {
    unwrap(await supabase.from('keeper_selections').delete().eq('id', sel.id))
    await load()
  }, `${c.full_name} removed from your keepers`)

  const byTeam = sels.reduce((m, s) => {
    const k = s.teams?.name ?? 'Team'
    ;(m[k] ||= []).push(s)
    return m
  }, {})

  return (
    <Stack>
      <Card
        title={`Keepers for ${season}`}
        subtitle={`Chosen: ${mine.length} of ${league.max_keepers}`}
      >
        {!league.keepers_enabled && <Notice tone="info">Keepers are turned off in this league.</Notice>}
        {league.keepers_enabled && !windowOpen && (
          <Notice tone="info">
            {deadlinePassed
              ? 'The keeper deadline has passed.'
              : 'Keeper selection is not open yet. Your commissioner opens it once the season ends.'}
            {isCommissioner && ' As commissioner you can still make changes.'}
          </Notice>
        )}
        {windowOpen && league.keeper_deadline && (
          <Notice tone="warn">
            Deadline: {new Date(league.keeper_deadline).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
          </Notice>
        )}
        <div className="mt-3"><ActionStatus error={act.error} done={act.done} /></div>

        {!myTeam ? (
          <Empty>You don't have a team in this league.</Empty>
        ) : cands.length === 0 ? (
          <div className="mt-3"><Empty>No players on your roster yet.</Empty></div>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {cands.map((c) => {
              const sel = selectedBy.get(c.roster_entry_id)
              const blocked = !!c.ineligible_reason
              return (
                <li key={c.roster_entry_id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{c.full_name}</span>
                      <span className="text-sm text-muted">{c.position} {c.nfl_team}</span>
                    </div>
                    <div className="mt-0.5 text-sm text-muted">
                      {c.draft_round == null ? 'Free agent pickup' : `Drafted round ${c.draft_round}`}
                      {c.years_kept > 0 && `, kept ${c.years_kept} ${c.years_kept === 1 ? 'time' : 'times'} already`}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      {blocked
                        ? <Badge tone="out">{c.ineligible_reason}</Badge>
                        : <Badge tone={sel ? 'alive' : 'gold'}>Costs a round {c.cost_round} pick</Badge>}
                    </div>
                  </div>
                  {sel ? (
                    <Button variant="secondary" small disabled={!canAct || act.busy} onClick={() => unkeep(sel, c)}>
                      Remove
                    </Button>
                  ) : (
                    <Button small disabled={!canAct || blocked || atLimit || act.busy} onClick={() => keep(c)}>
                      Keep
                    </Button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Card>

      <Card title="Declared keepers" subtitle={`Everyone's picks for ${season}`}>
        {Object.keys(byTeam).length === 0 ? (
          <Empty>Nobody has picked a keeper yet.</Empty>
        ) : (
          <div className="space-y-3">
            {Object.entries(byTeam).map(([team, rows]) => (
              <div key={team}>
                <div className="text-sm font-medium">{team}</div>
                <ul className="mt-1 space-y-0.5 text-sm text-muted">
                  {rows.map((r) => (
                    <li key={r.id}>{r.players?.full_name}, round {r.keeper_round}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Card>
    </Stack>
  )
}
