import { useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { Card, Empty, Notice, Spinner, useLeague } from '../ui'
import { fmtTime } from '../lib/rules'

const short = (v) => {
  if (v === null || v === undefined || v === '') return 'none'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

/** "max_keepers: 3 -> 2" lines for a settings change; scoring/roster objects list their changed keys. */
function settingsLines(detail) {
  const lines = []
  for (const [key, d] of Object.entries(detail ?? {})) {
    if (key === 'updated_at') continue
    const from = d.from, to = d.to
    if (from && to && typeof from === 'object' && typeof to === 'object') {
      for (const k of new Set([...Object.keys(from), ...Object.keys(to)])) {
        if (from[k] !== to[k]) lines.push(`${key.replace(/_/g, ' ')}, ${k}: ${short(from[k])} to ${short(to[k])}`)
      }
    } else {
      lines.push(`${key.replace(/_/g, ' ')}: ${short(from)} to ${short(to)}`)
    }
  }
  return lines
}

function describe(row) {
  const d = row.detail ?? {}
  switch (row.action) {
    case 'settings_changed': return { title: 'Changed league settings', lines: settingsLines(d) }
    case 'roster_add': return {
      title: `Added ${d.player} to ${d.team}`,
      lines: [d.draft_round == null ? 'Free agent' : `Drafted round ${d.draft_round}`, `Kept ${d.years_kept} time(s) already`],
    }
    case 'roster_edit': {
      const b = d.before ?? {}, a = d.after ?? {}
      const lines = []
      if (b.draft_round !== a.draft_round) lines.push(`Drafted round: ${short(b.draft_round)} to ${short(a.draft_round)}`)
      if (b.years_kept !== a.years_kept) lines.push(`Times kept: ${short(b.years_kept)} to ${short(a.years_kept)}`)
      if (b.team_id !== a.team_id) lines.push('Moved to a different team')
      if (b.active !== a.active) lines.push(a.active ? 'Put back on a roster' : 'Dropped from the roster')
      return { title: `Edited ${d.player}`, lines }
    }
    case 'roster_remove': return { title: `Removed ${d.player} from ${d.team}`, lines: [] }
    case 'draft_pick': return {
      title: `Draft pick: ${d.team} took ${d.player}`,
      lines: [`Round ${d.round}${d.overall ? `, pick ${d.overall} overall` : ''}`],
    }
    case 'draft_order_set': return { title: `Set the ${d.season} draft order`, lines: [] }
    case 'draft_board_built': return { title: `Built the ${d.season} draft board`, lines: [] }
    case 'keepers_finalized': return { title: `Finalized ${d.keepers} keeper(s) for ${d.season}`, lines: [] }
    case 'league_upgraded': return { title: `Upgraded the league for the ${d.season} season`, lines: [] }
    case 'schedule_generated': return { title: `Built the ${d.season} schedule (${d.weeks} weeks)`, lines: [] }
    case 'schedule_cleared': return { title: `Cleared the ${d.season} schedule`, lines: [] }
    case 'draft_started': return { title: `Started the ${d.season} draft`, lines: [] }
    case 'draft_paused': return { title: 'Paused the draft', lines: [] }
    case 'draft_resumed': return { title: 'Resumed the draft', lines: [] }
    case 'draft_pick_edited': return {
      title: `Changed ${d.team}'s pick`,
      lines: [`Round ${d.round}${d.overall ? `, pick ${d.overall} overall` : ''}: ${d.from} to ${d.to}`],
    }
    case 'draft_reset': return { title: `Ended and reset the ${d.season} draft`, lines: [`${d.picks_cleared} pick(s) cleared`] }
    case 'playoffs_built': return { title: `Built the ${d.season} playoffs`, lines: [] }
    case 'playoffs_advanced': return { title: `Advanced the ${d.season} playoffs`, lines: [`${d.games} new game(s)`] }
    case 'guillotine_cut': return { title: `${d.team} was cut in week ${d.week}`, lines: [`${d.points} points that week · ${d.season_points} on the season${d.auto ? ' · cut automatically' : ''}`] }
    case 'roster_import': return { title: `Imported rosters for ${d.teams} team${d.teams === 1 ? '' : 's'}`, lines: [`${d.added} added, ${d.updated} updated, ${d.dropped} dropped${d.renamed ? `, ${d.renamed} renamed` : ''}${d.skipped ? `, ${d.skipped} skipped` : ''} (${d.replace ? 'replaced rosters' : 'added to rosters'})`] }
    case 'lineup_edited': return { title: `Edited ${d.team}'s week ${d.week} lineup`, lines: [`${d.changes} change(s), ${d.season} season`] }
    case 'draft_pick_undone': return { title: 'Undid the last draft pick', lines: [] }
    case 'role_changed': return { title: `${d.member} is now a ${d.role}`, lines: [] }
    default: return { title: row.action.replace(/_/g, ' '), lines: [] }
  }
}

export default function ActivityLog() {
  const { league } = useLeague()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const data = unwrap(await supabase.from('commissioner_log')
          .select('id, action, detail, created_at, actor:profiles(display_name)')
          .eq('league_id', league.id).order('created_at', { ascending: false }).limit(100))
        if (live) setRows(data)
      } catch (e) {
        if (live) { setError(e.message); setRows([]) }
      }
    })()
    return () => { live = false }
  }, [league.id])

  if (rows === null) return <Spinner />

  return (
    <Card title="Activity" subtitle="The 100 most recent commissioner actions. Visible to every member.">
      <Notice tone="error">{error}</Notice>
      {rows.length === 0 ? <Empty>Nothing has been changed yet.</Empty> : (
        <ul className="divide-y divide-line">
          {rows.map((r) => {
            const { title, lines } = describe(r)
            return (
              <li key={r.id} className="py-3">
                <div className="flex items-start justify-between gap-3">
                  <span className="font-medium">{title}</span>
                  <span className="shrink-0 text-xs text-muted">{fmtTime(r.created_at)}</span>
                </div>
                <div className="text-sm text-muted">by {r.actor?.display_name ?? 'the system'}</div>
                {lines.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-sm text-muted">
                    {lines.map((l, i) => <li key={i}>{l}</li>)}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}
