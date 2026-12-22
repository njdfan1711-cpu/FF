import { useEffect, useState } from 'react'
import { every } from './refresh'

/**
 * The public health report (/api/status), checked once a minute while the app is on screen.
 * The answer is cached at Vercel's edge for 15 seconds, so any number of people watching costs the database nothing.
 * Returns null until the first answer (or if the check itself cannot be reached).
 */
export function useServiceStatus() {
  const [report, setReport] = useState(null)
  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const res = await fetch('/api/status', { cache: 'no-store' })
        const data = res.ok ? await res.json() : null
        if (alive) setReport(data)
      } catch { /* leave the last answer in place */ }
    }
    const stop = every(load, 60000, { runNow: true })
    return () => { alive = false; stop() }
  }, [])
  return report
}
