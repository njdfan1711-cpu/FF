import { useCallback, useEffect, useMemo, useState } from 'react'
import { Crown, Scissors } from 'lucide-react'
import { supabase, unwrap } from '../lib/supabase'
import { Avatar, Badge, Card, Empty, Notice, Spinner, Stack, useLeague } from '../ui'
import TeamWeekPicks from '../components/TeamWeekPicks'
import WeekStepper from '../components/WeekStepper'
import { fmtPts } from '../lib/lineup'

const FINAL_WEEK = 17

/** Guillotine league: everyone scores every week, the lowest score is cut, last team standing wins. */
export default function GuillotineTab() {
  const { league, teams, myTeam, guillotine } = useLeague()
  const season = league.current_season
  const [curWeek, setCurWeek] = useState(null)
  const [week, setWeek] = useState(null)
  const [rows, setRows] = useState(null)
  const [cuts, setCuts] = useState([])
  const [error, setError] = useState('')
  const [open, setOpen] = useState(null) // Start 'em once: team whose picks are showing

  useEffect(() => {
    supabase.rpc('current_nfl_week', { p_season: season }).then(({ data }) => {
      const w = Math.min(Number(data) || 1, FINAL_WEEK)
      setCurWeek(w)
      setWeek((x) => x ?? w)
    })
  }, [season])

  const load = useCallback(async () => {
    if (week === null) return
    try {
      const [b, c] = await Promise.all([
        supabase.rpc('guillotine_board', { p_league: league.id, p_season: season, p_week: week }),
        supabase.from('guillotine_cuts').select('week, points, season_points, team_id').eq('league_id', league.id).eq('season', season).order('week'),
      ])
      setRows(unwrap(b))
      setCuts(c.data ?? [])
      setError('')
    } catch (e) { setError(e.message); setRows((r) => r ?? []) }
  }, [league.id, season, week])

  useEffect(() => { setRows(null); load() }, [load])
  useEffect(() => { const iv = setInterval(load, 30000); return () => clearInterval(iv) }, [load])

  const cfg = useMemo(() => {
    const per = Number(league.guillotine_cuts_per_week ?? 1)
    const alive = (rows ?? []).filter((r) => r.cut_week === null || r.cut_week >= week).length
    const processed = (rows ?? []).some((r) => r.cut_week === week)
    const aliveAtStart = alive
    const n = week >= FINAL_WEEK ? Math.max(aliveAtStart - 1, 0) : Math.min(per, Math.max(aliveAtStart - 1, 0))
    return { per, processed, n, aliveAtStart }
  }, [rows, week, league.guillotine_cuts_per_week])

  if (rows === null || week === null) return <Spinner />
  const nameOf = (id) => teams.find((t) => t.id === id)?.name ?? 'Team'
  const eligible = week >= Math.max(Number(league.guillotine_first_week ?? 1), Number(league.guillotine_started_week ?? 1))
  // the cut line is the score of the last team inside the cut zone; anyone tied with that score is in the zone too
  const line = cfg.n > 0 ? Number(rows[rows.length - cfg.n]?.points) : null
  const danger = (i) => eligible && !cfg.processed && cfg.aliveAtStart > 1 && line !== null && Number(rows[i].points) <= line
  const myIdx = rows.findIndex((r) => r.team_id === myTeam?.id)
  const winner = guillotine?.winner

  return (
    <Stack>
      {error && <Notice tone="error">{error}</Notice>}
      {winner && (
        <Notice tone="success">
          <span className="inline-flex items-center gap-2 font-medium"><Crown size={16} aria-hidden="true" /> {winner.name} is the last team standing and wins the league.</span>
        </Notice>
      )}
      {guillotine?.my_cut_week && (
        <Notice tone="error">You were cut in Week {guillotine.my_cut_week}. {league.once_enabled ? 'Your team can’t make any more picks.' : 'Your players went back to the free-agent pool and your team can no longer set a lineup, bid or trade.'} You can still follow the rest of the league here.</Notice>
      )}

      <Card
        title="The guillotine"
        subtitle={`Every week all rosters score and the lowest ${cfg.per === 1 ? 'score is' : `${cfg.per} scores are`} cut. In Week ${FINAL_WEEK} only the top scorer survives. Last team standing wins.`}
      >
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <WeekStepper week={week} curWeek={curWeek} showNow onChange={setWeek} />
          {guillotine && <Badge tone="brand">{guillotine.alive} of {guillotine.total} alive</Badge>}
          {!eligible && <Badge tone="neutral">No cut this week</Badge>}
        </div>

        {rows.length === 0 ? <Empty>No scores for this week yet.</Empty> : (
          <ul className="overflow-hidden rounded-lg border border-rule">
            {rows.map((r, i) => {
              const cut = r.cut_week === week
              const risk = danger(i)
              const mine = r.team_id === myTeam?.id
              return (
                <li key={r.team_id}
                  className={`grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 border-b border-rule px-3 py-2.5 last:border-b-0 ${cut ? 'bg-out-soft/80' : risk ? 'bg-gold-soft/70' : mine ? 'bg-brand-soft/60' : 'bg-paper'}`}>
                  <span className="text-center font-display text-sm text-muted">{i + 1}</span>
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Avatar url={r.avatar_url} name={r.owner_name ?? ''} size={32} />
                    <div className="min-w-0">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className={`truncate text-sm font-semibold ${mine ? 'text-brand-dark' : 'text-ink'}`}>{r.team_name}</span>
                        {cut && <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-out/40 bg-out-soft px-2 py-px text-[11px] font-semibold text-out"><Scissors size={11} aria-hidden="true" />CUT</span>}
                        {risk && <span className="shrink-0 rounded-full border border-gold/40 bg-gold-soft px-2 py-px text-[11px] font-semibold text-gold">CUT ZONE</span>}
                        {cfg.processed && !cut && week >= FINAL_WEEK && i === 0 && <Crown size={14} className="shrink-0 text-gold" aria-label="Winner" />}
                      </div>
                      <div className="truncate text-xs text-muted">{r.owner_name}{mine ? ' · you' : ''} · {fmtPts(r.season_points)} season</div>
                    </div>
                  </div>
                  <div className="text-right font-display text-xl tabular-nums text-ink">{fmtPts(r.points)}</div>
                  {league.once_enabled && (
                    <div className="col-span-3 mt-1">
                      <button type="button" aria-expanded={open === r.team_id} onClick={() => setOpen(open === r.team_id ? null : r.team_id)}
                        className="text-xs font-medium text-brand-dark underline underline-offset-2">{open === r.team_id ? 'Hide picks' : 'Show picks'}</button>
                      {open === r.team_id && <TeamWeekPicks teamId={r.team_id} season={season} week={week} />}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}

        {eligible && !cfg.processed && myIdx >= 0 && danger(myIdx) && (
          <div className="mt-3"><Notice tone="warn">Right now your score is in the cut zone. Check your lineup before kickoffs.</Notice></div>
        )}
        <p className="mt-3 text-xs text-muted">
          The cut runs by itself once the week’s last game is final, usually Tuesday morning. Scores change live until then. If teams are tied for the cut, the lower season total goes; if that is tied too, the commissioner decides.
        </p>
      </Card>

      <Card title="Who has been cut" subtitle="In order, with the score that sent each team home.">
        {cuts.length === 0 ? <Empty>No one has been cut yet.</Empty> : (
          <ul className="divide-y divide-rule rounded-lg border border-rule">
            {cuts.map((c) => (
              <li key={c.team_id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-ink">{nameOf(c.team_id)}</div>
                  <div className="text-xs text-muted">Cut in Week {c.week}</div>
                </div>
                <div className="text-right text-sm tabular-nums text-ink">{fmtPts(c.points)}<div className="text-[11px] text-muted">pts that week</div></div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Stack>
  )
}
