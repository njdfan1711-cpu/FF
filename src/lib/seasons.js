import { useEffect, useState } from 'react'
import { supabase } from './supabase'

/** Every season that has a schedule for this league, newest first (always includes the current one). */
export function useSeasons(leagueId, currentSeason) {
  const [seasons, setSeasons] = useState([currentSeason])
  useEffect(() => {
    let alive = true
    supabase.from('matchups').select('season').eq('league_id', leagueId).then(({ data }) => {
      if (!alive || !data) return
      const all = new Set([currentSeason, ...data.map((r) => r.season)])
      setSeasons([...all].sort((a, b) => b - a))
    })
    return () => { alive = false }
  }, [leagueId, currentSeason])
  return seasons
}
