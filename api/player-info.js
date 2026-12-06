// Vercel serverless function: GET /api/player-info?id=<ESPN athlete id>
// Used by the "Info" tab of the player window. Any signed-in league member can call it. Results are kept for 30 minutes
// in the player_info_cache table (database file 18) so ESPN isn't asked every time someone opens a player.

import { createClient } from '@supabase/supabase-js'
import { fetchPlayerInfo } from '../server/playerInfo.js'

const TTL_MS = 30 * 60e3

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' })
  const id = String(req.query?.id ?? '')
  if (!/^[A-Za-z0-9-]{1,40}$/.test(id)) return res.status(400).json({ error: 'Bad player id' })

  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!token) return res.status(401).json({ error: 'Not signed in' })
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return res.status(500).json({ error: 'Missing SUPABASE_SERVICE_ROLE_KEY or project URL in Vercel environment variables' })
  const sb = createClient(url, key, { auth: { persistSession: false } })

  try {
    const { data: u, error: e1 } = await sb.auth.getUser(token)
    if (e1 || !u?.user) return res.status(401).json({ error: 'Your sign-in has expired. Sign in again.' })
    const { data: member } = await sb.from('league_members').select('league_id').eq('user_id', u.user.id).limit(1)
    if (!member?.length) return res.status(403).json({ error: 'Not a league member' })

    // team defenses have no player news
    if (id.startsWith('DEF-')) return res.status(200).json({ news: [], injuries: [], practice: [], bio: null, defense: true, warnings: [] })

    const { data: hit } = await sb.from('player_info_cache').select('data, fetched_at').eq('player_id', id).maybeSingle()
    if (hit && Date.now() - Date.parse(hit.fetched_at) < TTL_MS) {
      return res.status(200).json({ ...hit.data, cached: true, fetchedAt: hit.fetched_at })
    }

    const { data: pl } = await sb.from('players').select('injury_comment').eq('id', id).maybeSingle()
    const { data: lg } = await sb.from('leagues').select('current_season').limit(1).maybeSingle()
    const info = await fetchPlayerInfo(id, lg?.current_season ?? new Date().getFullYear(), pl?.injury_comment ?? null)

    const fetchedAt = new Date().toISOString()
    if (info.news.length || info.bio || info.injuries.length) {
      await sb.from('player_info_cache').upsert({ player_id: id, data: info, fetched_at: fetchedAt }, { onConflict: 'player_id' })
    }
    return res.status(200).json({ ...info, cached: false, fetchedAt })
  } catch (e) {
    console.error(e)
    return res.status(500).json({ error: String(e?.message || e) })
  }
}
