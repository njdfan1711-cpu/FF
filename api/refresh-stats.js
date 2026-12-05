// Vercel serverless function: /api/refresh-stats
//
// A second way to keep scores fresh, besides the background job in database file 02: any signed-in league member who has
// the site open pings this about once a minute. It runs the same poller, so it only does real work while games are live,
// about to start, or waiting on final stats, and it skips itself if the poller ran in the last 20 seconds.
// If the background job is working this is harmless; if it is not, scores still update whenever someone is looking.

import { createClient } from '@supabase/supabase-js'
import { run } from '../server/poll.js'

const MIN_GAP_MS = 20_000

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })

  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!token) return res.status(401).json({ error: 'Not signed in' })

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return res.status(500).json({ error: 'Missing SUPABASE_SERVICE_ROLE_KEY or project URL in Vercel environment variables' })
  const sb = createClient(url, key, { auth: { persistSession: false } })

  try {
    const { data, error } = await sb.auth.getUser(token)
    if (error || !data?.user) return res.status(401).json({ error: 'Your sign-in has expired. Sign in again.' })

    const { data: member, error: e2 } = await sb.from('league_members').select('league_id').eq('user_id', data.user.id).limit(1)
    if (e2) throw new Error(e2.message)
    if (!member?.length) return res.status(403).json({ error: 'Not a league member' })

    const { data: ps } = await sb.from('poll_state').select('last_scoreboard_at').eq('id', 1).maybeSingle()
    const last = ps?.last_scoreboard_at ? Date.parse(ps.last_scoreboard_at) : 0
    if (Date.now() - last < MIN_GAP_MS) return res.status(200).json({ skipped: 'recent' })

    return res.status(200).json(await run(sb, {}))
  } catch (e) {
    console.error(e)
    return res.status(500).json({ error: String(e?.message || e) })
  }
}
