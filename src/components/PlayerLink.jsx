import { useEffect, useMemo, useState } from 'react'
import { X } from 'lucide-react'
import { supabase, unwrap } from '../lib/supabase'
import { Badge, Spinner, useLeague } from '../ui'
import { fmtPts } from '../lib/lineup'
import TeamLogo from './TeamLogo'

const G = {
  passing: { g: 'Passing', cols: [['pass_yds', 'Yds'], ['pass_td', 'TD'], ['pass_int', 'Int'], ['pass_sacked', 'Sack']] },
  rushing: { g: 'Rushing', cols: [['rush_att', 'Att'], ['rush_yds', 'Yds'], ['rush_td', 'TD']] },
  receiving: { g: 'Receiving', cols: [['rec', 'Rec'], ['rec_yds', 'Yds'], ['rec_td', 'TD']] },
  fumbles: { g: 'Fumbles', cols: [['fum_lost', 'Lost']] },
  kicking: { g: 'Kicking', cols: [['fg_made', 'FG'], ['fg_att', 'Att'], ['fg_yds', 'Yds'], ['fg_40_49', '40-49'], ['fg_50_plus', '50+'], ['xp_made', 'XP'], ['xp_att', 'XPA']] },
  defense: { g: 'Defense', cols: [['def_sacks', 'Sck'], ['def_int', 'Int'], ['def_fum_rec', 'Fum'], ['def_tds', 'TD'], ['def_safeties', 'Saf'], ['def_blocked_kicks', 'Blk']] },
  allowed: { g: 'Allowed', cols: [['def_pts_allowed', 'Pts'], ['def_yds_allowed', 'Yds']] },
  special: { g: 'Special teams', cols: [['st_tds', 'TD']] },
}
const BY_POS = {
  QB: [G.passing, G.rushing, G.fumbles],
  RB: [G.rushing, G.receiving, G.fumbles],
  WR: [G.receiving, G.rushing, G.fumbles],
  TE: [G.receiving, G.rushing, G.fumbles],
  K: [G.kicking],
  DEF: [G.defense, G.allowed, G.special],
}
const POS_TONE = { QB: 'brand', RB: 'alive', WR: 'gold', TE: 'out', K: 'neutral', DEF: 'neutral' }

const cellNum = (v) => (v === null || v === undefined ? '–' : Number(v) % 1 ? Number(v).toFixed(1) : String(Number(v)))

function Result({ r }) {
  if (r.status === 'post') {
    const w = r.team_score > r.opp_score, t = r.team_score === r.opp_score
    return (
      <span>
        Final <span className={t ? 'text-muted' : w ? 'font-semibold text-alive' : 'font-semibold text-out'}>{t ? 'T' : w ? 'W' : 'L'} {r.team_score}–{r.opp_score}</span>
      </span>
    )
  }
  if (r.status === 'in') return <span className="font-medium text-brand-dark">Live {r.team_score}–{r.opp_score}</span>
  return <span className="text-muted">{new Date(r.kickoff_time).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
}

function PlayerStatsModal({ playerId, name, position, team, onClose }) {
  const { league } = useLeague()
  const [info, setInfo] = useState({ position, team })
  const [log, setLog] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const rows = unwrap(await supabase.rpc('player_game_log', { p_league: league.id, p_player: playerId, p_season: league.current_season }))
        if (alive) setLog(rows)
        if (alive && (!position || !team)) {
          const p = unwrap(await supabase.from('players').select('position, nfl_team').eq('id', playerId).maybeSingle())
          if (alive && p) setInfo({ position: p.position, team: p.nfl_team })
        }
      } catch (e) { if (alive) { setError(e.message); setLog([]) } }
    })()
    return () => { alive = false }
  }, [league.id, league.current_season, playerId, position, team])

  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const groups = BY_POS[info.position] ?? BY_POS.WR
  const flat = groups.flatMap((g) => g.cols.map(([k]) => k))

  const { rows, totals, played, avg } = useMemo(() => {
    const out = []
    const byWeek = new Map((log ?? []).map((r) => [r.week, r]))
    const maxWeek = Math.max(0, ...byWeek.keys())
    for (let w = 1; w <= maxWeek; w += 1) out.push(byWeek.get(w) ?? { week: w, bye: true })
    const scored = (log ?? []).filter((r) => r.points !== null && r.points !== undefined)
    const tot = {}
    flat.forEach((k) => { tot[k] = scored.reduce((s, r) => s + Number(r.stats?.[k] ?? 0), 0) })
    const pts = scored.reduce((s, r) => s + Number(r.points), 0)
    return { rows: out, totals: { ...tot, points: pts }, played: scored.length, avg: scored.length ? pts / scored.length : 0 }
  }, [log, flat.join()])

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/50 sm:items-center sm:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label={`${name} stats`} className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-t-2xl border border-line bg-paper shadow-xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-line p-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <TeamLogo abbr={info.team} size={28} />
              <h2 className="truncate font-display text-2xl tracking-wide text-ink">{name}</h2>
              {info.position && <Badge tone={POS_TONE[info.position]}>{info.position}</Badge>}
              {info.team && <span className="text-sm text-muted">{info.team}</span>}
            </div>
            <div className="mt-2 flex flex-wrap gap-2 text-xs">
              <Badge tone="brand">{fmtPts(totals.points)} pts this season</Badge>
              <Badge tone="neutral">{fmtPts(avg)} per game</Badge>
              <Badge tone="neutral">{played} game{played === 1 ? '' : 's'}</Badge>
            </div>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded p-1 text-muted hover:bg-mist"><X size={20} /></button>
        </div>

        <div className="overflow-auto p-4">
          {error && <p className="mb-2 text-sm text-out">{error}</p>}
          {log === null ? <Spinner /> : rows.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">No games found. Load the NFL schedule under Commissioner tools → NFL data.</p>
          ) : (
            <table className="w-full min-w-max border-separate border-spacing-0 text-sm">
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-brand-dark">
                  <th colSpan={5} className="rounded-tl-lg bg-brand-soft px-2 py-1 text-left font-medium">Game</th>
                  {groups.map((g, i) => (
                    <th key={g.g} colSpan={g.cols.length} className={`border-l border-paper bg-brand-soft px-2 py-1 text-center font-medium ${i === groups.length - 1 ? 'rounded-tr-lg' : ''}`}>{g.g}</th>
                  ))}
                </tr>
                <tr className="text-xs text-muted">
                  <th className="sticky left-0 bg-paper px-2 py-2 text-left font-medium">Wk</th>
                  <th className="px-2 py-2 text-left font-medium">Opp</th>
                  <th className="px-2 py-2 text-left font-medium">Result</th>
                  <th className="px-2 py-2 text-right font-medium" title="Average of this player's earlier games this season. There is no outside projection feed.">Proj*</th>
                  <th className="px-2 py-2 text-right font-medium text-ink">Fan pts</th>
                  {groups.flatMap((g) => g.cols.map(([k, label]) => <th key={k} className="px-2 py-2 text-right font-medium">{label}</th>))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => r.bye ? (
                  <tr key={r.week} className="text-muted">
                    <td className="sticky left-0 border-t border-line bg-paper px-2 py-2">{r.week}</td>
                    <td colSpan={4 + flat.length} className="border-t border-line px-2 py-2 italic">Bye week</td>
                  </tr>
                ) : (
                  <tr key={r.week} className="even:bg-mist/60">
                    <td className="sticky left-0 border-t border-line bg-paper px-2 py-2 font-medium">{r.week}</td>
                    <td className="whitespace-nowrap border-t border-line px-2 py-2">
                      {r.is_home ? 'vs' : '@'} <span className="font-medium">{r.opp}</span>
                    </td>
                    <td className="whitespace-nowrap border-t border-line px-2 py-2"><Result r={r} /></td>
                    <td className="border-t border-line px-2 py-2 text-right tabular-nums text-muted">{r.proj === null || r.proj === undefined ? '–' : fmtPts(r.proj)}</td>
                    <td className="border-t border-line px-2 py-2 text-right font-semibold tabular-nums text-ink">{r.points === null || r.points === undefined ? '–' : fmtPts(r.points)}</td>
                    {flat.map((k) => {
                      const v = r.stats?.[k]
                      return <td key={k} className={`border-t border-line px-2 py-2 text-right tabular-nums ${!v || Number(v) === 0 ? 'text-muted/60' : ''}`}>{r.stats ? cellNum(v) : '–'}</td>
                    })}
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td className="sticky left-0 border-t-2 border-line bg-paper px-2 py-2">Total</td>
                  <td colSpan={3} className="border-t-2 border-line px-2 py-2 text-xs font-normal text-muted">{played} game{played === 1 ? '' : 's'}</td>
                  <td className="border-t-2 border-line px-2 py-2 text-right tabular-nums text-ink">{fmtPts(totals.points)}</td>
                  {flat.map((k) => <td key={k} className="border-t-2 border-line px-2 py-2 text-right tabular-nums">{cellNum(totals[k])}</td>)}
                </tr>
              </tbody>
            </table>
          )}
          <p className="mt-3 text-xs text-muted">
            Fantasy points use your league&apos;s scoring. *Proj is the average of this player&apos;s earlier games this season, not an outside projection.
          </p>
        </div>
      </div>
    </div>
  )
}

/** A player's name that opens a week-by-week stats window when clicked. */
export default function PlayerLink({ id, name, position, team, className = '', children }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title={`${name}: full stats`}
        className={`text-left underline-offset-2 hover:text-brand-dark hover:underline focus-visible:underline ${className}`}>
        {children ?? name}
      </button>
      {open && <PlayerStatsModal playerId={id} name={name} position={position} team={team} onClose={() => setOpen(false)} />}
    </>
  )
}
