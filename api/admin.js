// Vercel serverless function: /api/admin
// Lets a signed-in COMMISSIONER run NFL data tools from the app (no SQL, no command line).
//   { action: "syncPlayers" }                         load every team's players + D/ST rows
//   { action: "syncSchedule", year: 2026 }            load the full regular-season NFL schedule
//   { action: "liveStatus" }                         health check: is live scoring running, which games have stats
//   { action: "refreshInjuries" }                   update the red injury / suspension flags now
//   { action: "backfillWeek", year: 2026, week: 12 }  pull stats for one week (finished or live)
// The caller proves who they are with their Supabase sign-in token (Authorization: Bearer ...).

import { createClient } from '@supabase/supabase-js'
import { run } from '../server/poll.js'
import { refreshInjuries, syncPlayers, syncSchedule } from '../server/sync.js'
import { liveStatus } from '../server/status.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })

  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!token) return res.status(401).json({ error: 'Not signed in' })

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    return res.status(500).json({ error: 'Missing SUPABASE_SERVICE_ROLE_KEY or project URL in Vercel environment variables' })
  }
  const sb = createClient(url, key, { auth: { persistSession: false } })

  try {
    const { data, error } = await sb.auth.getUser(token)
    if (error || !data?.user) return res.status(401).json({ error: 'Your sign-in has expired. Sign in again.' })

    const { data: rows, error: e2 } = await sb.from('league_members')
      .select('league_id').eq('user_id', data.user.id).eq('role', 'commissioner').limit(1)
    if (e2) throw new Error(e2.message)
    if (!rows?.length) return res.status(403).json({ error: 'Only a league commissioner can do that' })

    let body = req.body
    if (typeof body === 'string') { try { body = JSON.parse(body) } catch { body = {} } }
    body = body && typeof body === 'object' ? body : {}
    const year = Number(body.year) || undefined
    const week = Number(body.week) || undefined

    switch (body.action) {
      case 'syncPlayers':
        return res.status(200).json(await syncPlayers(sb))
      case 'syncSchedule':
        return res.status(200).json(await syncSchedule(sb, year))
      case 'liveStatus':
        return res.status(200).json(await liveStatus(sb))
      case 'refreshInjuries':
        return res.status(200).json(await refreshInjuries(sb))
      case 'backfillWeek':
        if (!year || !week) return res.status(400).json({ error: 'Enter a season and a week' })
        return res.status(200).json(await run(sb, { force: true, year, seasontype: 2, week }))
      default:
        return res.status(400).json({ error: 'Unknown action' })
    }
  } catch (e) {
    console.error(e)
    return res.status(500).json({ error: String(e?.message || e) })
  }
}
