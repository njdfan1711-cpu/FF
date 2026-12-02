// Vercel serverless function: /api/poll-nfl-stats
//
// Called every 30 seconds by Supabase pg_cron (see database/02_cron_and_realtime.sql), but only while
// games are on or about to start. All the logic lives in server/poll.js.
//
// Environment variables (Vercel -> Project -> Settings -> Environment Variables):
//   POLL_SECRET                 shared secret; the cron job sends it in the x-poll-secret header
//   SUPABASE_SERVICE_ROLE_KEY   server-only key. NEVER give this a VITE_ prefix.
//   VITE_SUPABASE_URL           already set for the website; reused here (or set SUPABASE_URL)

import { createClient } from '@supabase/supabase-js'
import { run } from '../server/poll.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })

  const secret = process.env.POLL_SECRET
  if (!secret || req.headers['x-poll-secret'] !== secret) {
    return res.status(401).json({ error: 'unauthorized' })
  }

  let body = req.body
  if (typeof body === 'string') { try { body = JSON.parse(body) } catch { body = {} } }
  body = body && typeof body === 'object' ? body : {}

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    return res.status(500).json({ error: 'Missing SUPABASE_SERVICE_ROLE_KEY or project URL in Vercel environment variables' })
  }
  const sb = createClient(url, key, { auth: { persistSession: false } })

  try {
    return res.status(200).json(await run(sb, body))
  } catch (e) {
    console.error(e)
    return res.status(500).json({ error: String(e?.message || e) })
  }
}
