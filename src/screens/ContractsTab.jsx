import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Empty, Notice, Select, Spinner, Stack, useAction, useLeague } from '../ui'
import { shortName } from '../lib/lineup'
import PlayerLink from '../components/PlayerLink'

/** Dynasty: cap space, contracts, length choices and offseason extensions. */
export default function ContractsTab() {
  const { league, teams, myTeam } = useLeague()
  const season = league.current_season
  const [teamId, setTeamId] = useState(myTeam?.id ?? teams[0]?.id)
  const [rows, setRows] = useState(null)
  const [dead, setDead] = useState([])
  const [error, setError] = useState('')
  const act = useAction()
  const mine = teamId === myTeam?.id

  const load = useCallback(async () => {
    try {
      const [r, d] = await Promise.all([
        supabase.rpc('dynasty_roster', { p_team: teamId }),
        supabase.from('dynasty_dead_money').select('id, season, amount, player:players(full_name)').eq('team_id', teamId).order('season'),
      ])
      setRows(unwrap(r))
      setDead(unwrap(d).filter((x) => x.season >= season))
      setError('')
    } catch (e) { setError(e.message); setRows((x) => x ?? []) }
  }, [teamId, season])
  useEffect(() => { setRows(null); load() }, [load])

  if (rows === null) return <Spinner />

  const sum = (list, f) => list.reduce((t, x) => t + f(x), 0)
  const deadIn = (y) => sum(dead.filter((x) => x.season === y), (x) => x.amount)
  const salaryIn = (y) => sum(rows, (r) => (r.end_season >= y ? r.salary : r.next_end >= y ? r.next_salary : 0))
  const used = salaryIn(season) + deadIn(season)
  const space = league.dynasty_cap - used
  const minYears = league.dynasty_min_years ?? 1
  const years = Array.from({ length: league.dynasty_max_years - minYears + 1 }, (_, i) => minYears + i)
  const tagsPerTeam = league.dynasty_tags_per_team ?? 0
  const tagsUsed = rows.filter((r) => r.tagged).length

  const run = (fn, args, message) => act.run(async () => {
    unwrap(await supabase.rpc(fn, args))
    await load()
  }, message)

  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      <Card title="Salary cap" action={
        <Select aria-label="Team" value={teamId} onChange={(e) => setTeamId(e.target.value)} className="!w-auto max-w-[11rem]">
          {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
      }>
        <div className="flex flex-wrap gap-2">
          <Badge tone="brand">{used} of {league.dynasty_cap} used</Badge>
          <Badge tone={space < 0 ? 'out' : 'alive'}>{space} space</Badge>
          {deadIn(season) > 0 && <Badge tone="gold">{deadIn(season)} dead money</Badge>}
          {tagsPerTeam > 0 && <Badge tone="neutral">{tagsUsed} of {tagsPerTeam} franchise tag{tagsPerTeam === 1 ? '' : 's'} used</Badge>}
        </div>
        {space < 0 && <div className="mt-3"><Notice tone="warn">Over the cap. No pickups until players are dropped.</Notice></div>}
        <div className="mt-3 grid grid-cols-4 gap-2 text-center">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="rounded-lg border border-rule py-2">
              <div className="text-xs text-muted">{season + i}</div>
              <div className="font-display text-lg tabular-nums">{salaryIn(season + i) + deadIn(season + i)}</div>
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted">Money already committed in each season.</p>
      </Card>

      <Card title="Contracts" subtitle={league.dynasty_extensions_open ? 'The extension window is open for expiring contracts.' : 'A new signing is 1 year until you choose a length. You can choose once.'}>
        <div className="mb-3 empty:hidden"><ActionStatus error={act.error} done={act.done} /></div>
        {rows.length === 0 ? <Empty>No players under contract.</Empty> : (
          <ul className="divide-y divide-rule rounded-lg border border-rule">
            {rows.map((r) => {
              const left = r.end_season - season + 1
              const expiring = r.end_season <= season
              return (
                <li key={r.player_id} className="px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <PlayerLink id={r.player_id} name={r.full_name} position={r.position} team={r.nfl_team} className="block truncate text-sm font-semibold text-ink">
                        {shortName(r.full_name, r.position, r.nfl_team)}
                      </PlayerLink>
                      <div className="text-xs text-muted">{r.position} · {r.nfl_team ?? 'FA'} · {expiring ? 'Expiring' : `${left} seasons, through ${r.end_season}`}</div>
                      {r.next_salary !== null && <div className="text-xs text-brand-dark">{r.tagged ? 'Franchise tag' : 'Extended'}: {r.next_salary} a season through {r.next_end}</div>}
                    </div>
                    <div className="font-display text-xl tabular-nums">{r.salary}</div>
                  </div>
                  {mine && r.can_choose && (
                    <Select aria-label={`Contract length for ${r.full_name}`} value="" disabled={act.busy} className="mt-2"
                      onChange={(e) => {
                        const n = Number(e.target.value)
                        if (n && window.confirm(`Sign ${r.full_name} for ${n} season(s) at ${r.salary}? You can’t change it later.`)) run('dynasty_set_years', { p_team: teamId, p_player: r.player_id, p_years: n }, 'Contract set')
                      }}>
                      <option value="">Choose contract length…</option>
                      {years.map((n) => <option key={n} value={n}>{n} season{n > 1 ? 's' : ''}</option>)}
                    </Select>
                  )}
                  {mine && league.dynasty_extensions_open && expiring && tagsPerTeam > 0 && (r.tagged || r.next_salary === null) && (
                    <div className="mt-2">
                      {r.tagged ? (
                        <Button small variant="secondary" disabled={act.busy} onClick={() => run('dynasty_tag', { p_team: teamId, p_player: r.player_id, p_on: false }, 'Tag removed')}>Remove franchise tag</Button>
                      ) : (
                        <Button small variant="secondary" disabled={act.busy || tagsUsed >= tagsPerTeam}
                          onClick={() => {
                            if (window.confirm(`Franchise tag ${r.full_name} for 1 season at ${r.tag_salary}?`)) run('dynasty_tag', { p_team: teamId, p_player: r.player_id, p_on: true }, 'Franchise tag applied')
                          }}>
                          Franchise tag at {r.tag_salary} (1 season)
                        </Button>
                      )}
                    </div>
                  )}
                  {mine && league.dynasty_extensions_open && expiring && !r.tagged && (
                    <div className="mt-2">
                      <Select aria-label={`Extend ${r.full_name}`} value="" disabled={act.busy}
                        onChange={(e) => {
                          if (e.target.value === '') return
                          run('dynasty_extend', { p_team: teamId, p_player: r.player_id, p_years: Number(e.target.value) }, 'Saved')
                        }}>
                        <option value="">{r.next_salary !== null ? 'Change extension…' : `Extend at ${r.extend_salary} a season…`}</option>
                        {years.map((n) => <option key={n} value={n}>{n} more season{n > 1 ? 's' : ''} at {r.extend_salary}</option>)}
                        {r.next_salary !== null && <option value="0">Cancel extension</option>}
                      </Select>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Card>

      {dead.length > 0 && (
        <Card title="Dead money">
          <ul className="divide-y divide-rule rounded-lg border border-rule text-sm">
            {dead.map((d) => (
              <li key={d.id} className="flex justify-between px-3 py-2"><span>{d.season} · {d.player?.full_name}</span><span className="tabular-nums">{d.amount}</span></li>
            ))}
          </ul>
        </Card>
      )}
    </Stack>
  )
}
