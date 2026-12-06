import { supabase } from './supabase'

/** News, practice and injury notes for the player window's Info tab (served by /api/player-info). */
export async function loadPlayerInfo(id) {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Sign in again to load player news.')
  const res = await fetch(`/api/player-info?id=${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || `Player news is unavailable right now (${res.status}).`)
  return body
}
