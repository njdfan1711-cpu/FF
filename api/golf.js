// /api/golf: refreshes the golf schedule and scores. Called by the 5-minute cron job (x-poll-secret)
// and by signed-in users with a golf screen open. runGolf skips itself if it ran in the last minute.
import { createClient } from '@supabase/supabase-js'
import { runGolf } from '../server/golf.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return res.status(500).json({ error: 'Missing SUPABASE_SERVICE_ROLE_KEY or project URL in Vercel' })
  const sb = createClient(url, key, { auth: { persistSession: false } })
  try {
    const secret = process.env.POLL_SECRET
    if (!secret || req.headers['x-poll-secret'] !== secret) {
      const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
      const { data, error } = token ? await sb.auth.getUser(token) : { error: true }
      if (error || !data?.user) return res.status(401).json({ error: 'Not signed in' })
    }
    return res.status(200).json(await runGolf(sb))
  } catch (e) {
    console.error(e)
    return res.status(500).json({ error: String(e?.message || e) })
  }
}
