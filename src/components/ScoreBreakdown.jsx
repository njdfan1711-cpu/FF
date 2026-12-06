import { useEffect, useMemo, useState } from 'react'
import { X } from 'lucide-react'
import { supabase, unwrap } from '../lib/supabase'
import { Spinner, useLeague } from '../ui'
import { DEFAULT_SCORING, scoreLines } from '../lib/rules'
import { fmtPts } from '../lib/lineup'
import StatusPills from './StatusPills'

const sign = (v) => (v > 0 ? `+${fmtPts(v)}` : fmtPts(v))
const rateText = (l) => (l.count === null ? '' : `${l.count} × ${Number(l.rate)}`)

/** Pop-up with the scoring log for one player in one week: every stat, its points, and the total. */
export default function ScoreBreakdown({ player, week, season, onClose }) {
  const { league } = useLeague()
  const [row, setRow] = useState(undefined) // undefined = loading, null = no game found
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    supabase.rpc('player_game_log', { p_league: league.id, p_player: player.player_id, p_season: season })
      .then((res) => {
        if (!alive) return
        try { setRow(unwrap(res).find((r) => r.week === week && r.stats) ?? null) } catch (e) { setError(e.message); setRow(null) }
      })
    return () => { alive = false }
  }, [league.id, player.player_id, season, week])

  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const sc = useMemo(() => ({ ...DEFAULT_SCORING, ...(league.scoring_settings ?? {}) }), [league.scoring_settings])
  const lines = useMemo(() => (row ? scoreLines(row.stats, sc) : []), [row, sc])
  const total = Number(row?.points ?? player.points ?? 0)
  // if the lines don't add up to the stored total (scoring changed mid-week, rounding), show the gap instead of hiding it
  const gap = Math.round((total - lines.reduce((t, l) => t + l.pts, 0)) * 100) / 100

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/50 sm:items-center sm:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label={`${player.full_name} scoring, week ${week}`}
        className="max-h-[85vh] w-full max-w-md overflow-auto rounded-t-2xl border border-line bg-paper shadow-xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-line p-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate font-display text-xl tracking-wide text-ink">{player.full_name}</h2>
              <StatusPills status={player.injury_status} note={player.injury_note} bye={player.on_bye} />
            </div>
            <div className="mt-0.5 text-xs text-muted">
              {player.position} · {player.nfl_team ?? 'FA'} · Week {week}{row ? ` · ${row.is_home ? 'vs' : '@'} ${row.opp}` : ''}
              {row?.status === 'in' ? ' · Live' : row?.status === 'post' ? ` · Final ${row.team_score}–${row.opp_score}` : ''}
            </div>
          </div>
          <div className="flex items-start gap-2">
            <div className="text-right">
              <div className="font-display text-3xl tabular-nums leading-none text-ink">{fmtPts(total)}</div>
              <div className="text-[11px] uppercase tracking-wide text-muted">points</div>
            </div>
            <button type="button" aria-label="Close" onClick={onClose} className="rounded-full p-1 text-muted hover:bg-mist"><X size={20} /></button>
          </div>
        </div>

        <div className="p-4">
          {error && <p className="mb-2 text-sm text-out">{error}</p>}
          {row === undefined ? <Spinner /> : row === null ? (
            <p className="text-sm text-muted">No stats yet for this week. Points show up once his game starts.</p>
          ) : lines.length === 0 && gap === 0 ? (
            <p className="text-sm text-muted">No scoring stats this week.</p>
          ) : (
            <ul className="divide-y divide-rule overflow-hidden rounded-lg border border-rule">
              {lines.map((l) => (
                <li key={l.label} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-ink">{l.label}</div>
                    {l.count !== null && <div className="text-xs text-muted">{rateText(l)}</div>}
                  </div>
                  <div className={`shrink-0 text-sm font-semibold tabular-nums ${l.pts < 0 ? 'text-out' : 'text-ink'}`}>{sign(l.pts)}</div>
                </li>
              ))}
              {gap !== 0 && (
                <li className="flex items-center justify-between gap-3 bg-mist px-3 py-2">
                  <div className="text-sm text-muted">Other adjustments</div>
                  <div className="shrink-0 text-sm font-semibold tabular-nums text-muted">{sign(gap)}</div>
                </li>
              )}
              <li className="flex items-center justify-between gap-3 bg-brand-soft px-3 py-2">
                <div className="text-sm font-semibold text-brand-dark">Total</div>
                <div className="text-sm font-semibold tabular-nums text-brand-dark">{fmtPts(total)}</div>
              </li>
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
