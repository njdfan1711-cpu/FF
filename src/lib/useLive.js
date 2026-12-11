import { useEffect, useState } from 'react'

/** Live games for one week, refreshed every 15 seconds while the app is on screen. Returns Map(team -> { text, ball }). */
export function useLive(season, week) {
  const [games, setGames] = useState([])
  useEffect(() => {
    let alive = true
    const load = async () => {
      if (document.hidden) return
      try {
        const res = await fetch('/api/live')
        const data = res.ok ? await res.json() : null
        if (alive) setGames(data?.games ?? [])
      } catch { if (alive) setGames([]) } // no live data: the rows just show the usual game text
    }
    load()
    const iv = setInterval(load, 15000)
    document.addEventListener('visibilitychange', load)
    return () => { alive = false; clearInterval(iv); document.removeEventListener('visibilitychange', load) }
  }, [])
  const now = games.filter((g) => g.season === season && g.week === week && g.seasonType === 2)
  return new Map(now.flatMap((g) => g.teams.map((t) => [t, g])))
}
