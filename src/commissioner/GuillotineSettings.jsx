import { useCallback, useEffect, useState } from 'react'
import { Scissors } from 'lucide-react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Badge, Button, Card, Field, Notice, NumInput, Select, Spinner, Stack, Toggle, useAction, useLeague } from '../ui'
import { toNum } from '../lib/rules'
import { fmtPts } from '../lib/lineup'

const FINAL_WEEK = 17

export default function GuillotineSettings() {
  const { league, teams, reload, refreshGuillotine } = useLeague()
  const season = league.current_season
  const [on, setOn] = useState(!!league.guillotine_enabled)
  const [first, setFirst] = useState(String(league.guillotine_first_week ?? 1))
  const [per, setPer] = useState(String(league.guillotine_cuts_per_week ?? 1))
  const save = useAction()

  const f = toNum(first), c = toNum(per)
  const alive = teams.length || league.num_teams
  const weeksNeeded = f && c ? Math.ceil((alive - 1) / c) : null
  const lastCut = weeksNeeded ? f + weeksNeeded - 1 : null

  const submit = () => save.run(async () => {
    if (!Number.isInteger(f) || f < 1 || f > FINAL_WEEK) throw new Error(`First elimination week must be 1 to ${FINAL_WEEK}.`)
    if (!Number.isInteger(c) || c < 1 || c > 6) throw new Error('Teams cut per week must be 1 to 6.')
    unwrap(await supabase.from('leagues').update({ guillotine_enabled: on, guillotine_first_week: f, guillotine_cuts_per_week: c, ...(on && league.once_enabled ? { once_head_to_head: false } : {}) }).eq('id', league.id))
    await reload()
    refreshGuillotine?.()
  }, 'Guillotine settings saved')

  return (
    <Stack>
      <Card title="Guillotine mode" subtitle="An optional league type with no schedule. Every week all rosters score, and the lowest score is cut. Play continues until one team is left.">
        <div className="space-y-4">
          <Toggle
            checked={on}
            onChange={setOn}
            label="Run this league as a guillotine league"
            hint={league.once_enabled
              ? 'The Matchup, Standings and Playoffs tabs are replaced by a Guillotine tab. A cut team can’t make any more picks.'
              : 'Off by default. When on, the Matchup, Standings and Playoffs tabs are replaced by a Guillotine tab. A cut team’s players go back to the free-agent pool, and that team can no longer set a lineup, bid, add players or trade.'}
          />
          <div className="grid grid-cols-2 gap-3">
            <Field label="First elimination week"><NumInput step="1" min="1" max="17" value={first} onChange={setFirst} /></Field>
            <Field label="Teams cut per week"><NumInput step="1" min="1" max="6" value={per} onChange={setPer} /></Field>
          </div>
          {lastCut && (
            <Notice tone={lastCut > FINAL_WEEK ? 'warn' : 'info'}>
              With {alive} teams cutting {c} a week starting in Week {f}, one team would be left after Week {lastCut}.
              {lastCut > FINAL_WEEK
                ? ` That is past Week ${FINAL_WEEK}, so in Week ${FINAL_WEEK} everyone except the top scorer is cut. Start earlier or cut more per week to avoid that.`
                : lastCut < FINAL_WEEK ? ` The remaining weeks (to Week ${FINAL_WEEK}) would not be played for the title. Start later to stretch the season.` : ' That lines up with the end of the season.'}
            </Notice>
          )}
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
            <li>Weeks before you switch it on are never cut. Turning it on in Week 8 starts cutting with the first finished week from then on, as long as that is at or after the first elimination week.</li>
            <li>Ties for the cut: the team with the lower season total goes. If that is tied too, you pick.</li>
            <li>The cut runs by itself after the week’s last game is final (the 10-minute job from database file 14 must be running), or you can run it below.</li>
          </ul>
          <ActionStatus error={save.error} done={save.done} />
          <Button onClick={submit} disabled={save.busy}>{save.busy ? 'Saving…' : 'Save'}</Button>
        </div>
      </Card>

      {league.guillotine_enabled && <RunCut />}
    </Stack>
  )
}

function RunCut() {
  const { league, reload, refreshGuillotine } = useLeague()
  const season = league.current_season
  const [week, setWeek] = useState(null)
  const [pv, setPv] = useState(null)
  const [picked, setPicked] = useState([])
  const [result, setResult] = useState(null)
  const act = useAction()

  useEffect(() => {
    supabase.rpc('current_nfl_week', { p_season: season }).then(({ data }) => setWeek(Math.max(1, Math.min((Number(data) || 1) - 1, FINAL_WEEK))))
  }, [season])

  const load = useCallback(async () => {
    if (week === null) return
    try { setPv(unwrap(await supabase.rpc('guillotine_preview', { p_league: league.id, p_week: week }))) } catch (e) { setPv({ error: e.message }) }
  }, [league.id, week])
  useEffect(() => { setPv(null); setPicked([]); setResult(null); load() }, [load])

  const run = (force) => {
    const names = (pv.tie?.length && pv.need > 0 ? pv.tie.filter((t) => picked.includes(t.team_id)) : pv.definite).map((t) => t.team)
    const msg = `Cut ${names.join(' and ') || 'the lowest team'} from the league? This releases their players and can't be undone.${force ? '\n\nSome of this week\'s games are not final yet, so scores may still change.' : ''}`
    if (!window.confirm(msg)) return
    act.run(async () => {
      const r = unwrap(await supabase.rpc('guillotine_run_week', { p_league: league.id, p_week: week, p_pick: pv.need > 0 ? picked : null, p_force: !!force }))
      setResult(r)
      await reload(); refreshGuillotine?.(); await load()
    }, '')
  }

  const weeks = Array.from({ length: FINAL_WEEK }, (_, i) => i + 1)
  const tiePicks = pv && pv.need > 0
  const canRun = pv && !pv.error && pv.eligible && !pv.processed && pv.alive > 1 && (!tiePicks || picked.length === pv.need)

  return (
    <Card title="Run the cut" subtitle="This normally happens by itself. Use it if the automatic cut is waiting on a tie, or to run a week early.">
      <div className="mb-3 max-w-xs">
        <Field label="Week">
          <Select value={week ?? ''} onChange={(e) => setWeek(Number(e.target.value))}>
            {weeks.map((w) => <option key={w} value={w}>Week {w}</option>)}
          </Select>
        </Field>
      </div>
      {pv === null ? <Spinner /> : pv.error ? <Notice tone="error">{pv.error}</Notice> : (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap gap-2">
            <Badge tone={pv.ready ? 'alive' : 'gold'}>{pv.games_final} of {pv.games} games final</Badge>
            <Badge tone="neutral">{pv.alive} teams alive</Badge>
            {pv.processed && <Badge tone="brand">Already cut</Badge>}
          </div>

          {!pv.eligible ? <Notice tone="info">This week is before the first elimination week (or before guillotine mode was switched on), so nobody is cut.</Notice>
            : pv.processed ? <Notice tone="info">This week’s cut has already been done. See the Guillotine tab or the Activity log.</Notice>
            : pv.alive <= 1 ? <Notice tone="success">Only one team is left. The league is decided.</Notice>
            : (
              <>
                {pv.definite.length > 0 && (
                  <div>
                    <div className="mb-1 font-medium text-ink">{tiePicks ? 'Cut for sure:' : 'Would be cut:'}</div>
                    <ul className="divide-y divide-rule rounded-lg border border-rule bg-out-soft/60">
                      {pv.definite.map((t) => (
                        <li key={t.team_id} className="flex items-center justify-between px-3 py-2"><span className="inline-flex items-center gap-1.5 font-medium text-ink"><Scissors size={14} aria-hidden="true" />{t.team}</span><span className="tabular-nums text-muted">{fmtPts(t.points)} pts · {fmtPts(t.season_points)} season</span></li>
                      ))}
                    </ul>
                  </div>
                )}
                {tiePicks && (
                  <div>
                    <Notice tone="warn">A tie needs your decision. These teams have the same score and the same season total. Pick {pv.need} to cut.</Notice>
                    <ul className="mt-2 divide-y divide-rule rounded-lg border border-rule">
                      {pv.tie.map((t) => (
                        <li key={t.team_id}>
                          <label className="flex cursor-pointer items-center gap-3 px-3 py-2">
                            <input type="checkbox" checked={picked.includes(t.team_id)}
                              onChange={(e) => setPicked((p) => (e.target.checked ? (p.length < pv.need ? [...p, t.team_id] : p) : p.filter((x) => x !== t.team_id)))} />
                            <span className="font-medium text-ink">{t.team}</span>
                            <span className="ml-auto tabular-nums text-muted">{fmtPts(t.points)} pts · {fmtPts(t.season_points)} season</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <ActionStatus error={act.error} />
                <div className="flex flex-wrap gap-2">
                  <Button disabled={act.busy || !canRun || !pv.ready} onClick={() => run(false)}>{act.busy ? 'Cutting…' : 'Run the cut'}</Button>
                  {!pv.ready && <Button variant="secondary" disabled={act.busy || !canRun} onClick={() => run(true)}>Cut anyway (games not final)</Button>}
                </div>
                {!pv.ready && <p className="text-xs text-muted">Wait until every game is final so scores can’t change, or cut anyway if you are sure.</p>}
              </>
            )}
          {result?.status === 'cut' && <Notice tone="success">Cut: {result.cut.map((c) => c.team).join(', ')}. {result.alive} team{result.alive === 1 ? '' : 's'} left.</Notice>}
        </div>
      )}
    </Card>
  )
}
