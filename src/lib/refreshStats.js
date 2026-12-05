import { supabase } from './supabase'

/** Nudges the score poller. Safe to call often: the server skips it if it ran in the last 20 seconds. Errors are ignored. */
export async function pingStats() {
  try {
    const { data } = await supabase.auth.getSession()
    const token = data.session?.access_token
    if (!token) return
    await fetch('/api/refresh-stats', { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
  } catch { /* offline or deploy in progress: try again next minute */ }
}
