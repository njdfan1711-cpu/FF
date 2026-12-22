import { supabase, unwrap } from './supabase'

/** Dollars from cents: 3900 becomes "$39". */
export const money = (cents) => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`

/** Free for the season, or already paid for it? (the database decides; this is only the summary it returns) */
export async function loadBilling(leagueId) {
  const { data, error } = await supabase.rpc('league_billing_status', { p_league: leagueId })
  return error ? null : data      // null when database file 31 has not been run yet: the app then treats every league as active
}

/** Asks the server for a Stripe Checkout page for this league, then sends the browser there. */
export async function startCheckout(leagueId) {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Your sign-in has expired. Sign in again.')
  const res = await fetch('/api/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ leagueId }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.url) throw new Error(body.error || `Checkout failed (${res.status})`)
  window.location.assign(body.url)
}

export async function redeemCode(leagueId, code) {
  return unwrap(await supabase.rpc('redeem_license', { p_league: leagueId, p_code: code }))
}
