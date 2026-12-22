import { useEffect, useState } from 'react'
import { every } from '../lib/refresh'
import { supabase, unwrap } from '../lib/supabase'
import { Spinner, useLeague } from '../ui'
import { fmtPts, slotRank } from '../lib/lineup'
import PlayerLink from './PlayerLink'

/** One team's starters for a week. In Start 'em once leagues the database only returns picks you're allowed to see. */
export default function TeamWeekPicks({ teamId, season, week }) {
  const { myTeam } = useLeague()
  const [rows, setRows] = useState(null)

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const d = unwrap(await supabase.rpc('lineup_view', { p_team: teamId, p_season: season, p_week: week }))
        if (alive) setRows(d)
      } catch { if (alive) setRows([]) }
    }
    setRows(null)
    load()
    const stop = every(load, 30000)
    return () => { alive = false; stop() }
  }, [teamId, season, week])

  if (rows === null) return <Spinner />
  return (
    <div className="border-t border-rule bg-mist/60 px-3 py-2">
      {[...rows].sort((a, b) => slotRank(a.slot) - slotRank(b.slot)).map((r) => (
        <div key={r.player_id} className="flex items-center justify-between gap-2 py-1 text-sm">
          <span className="min-w-0 truncate"><span className="mr-2 inline-block w-10 text-xs text-muted">{r.slot}</span>
            <PlayerLink id={r.player_id} name={r.full_name} position={r.position} team={r.nfl_team} /></span>
          <span className="tabular-nums">{fmtPts(r.points)}</span>
        </div>
      ))}
      {rows.length === 0 && <p className="text-sm text-muted">No picks to show.</p>}
      {teamId !== myTeam?.id && <p className="mt-1 text-xs text-muted">Picks stay hidden until the player’s kickoff.</p>}
    </div>
  )
}
