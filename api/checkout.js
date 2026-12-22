// Vercel serverless function: POST /api/checkout   { leagueId }
// A signed-in COMMISSIONER asks to upgrade their league for the current season. Returns { url }: the Stripe Checkout page.
// The price comes from the database (unlocked_price_cents), never from the browser.
import { appUrl, createCheckoutSession, serviceClient } from '../server/billing.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!token) return res.status(401).json({ error: 'Not signed in' })

  try {
    const sb = serviceClient()
    const { data: auth, error: authErr } = await sb.auth.getUser(token)
    if (authErr || !auth?.user) return res.status(401).json({ error: 'Your sign-in has expired. Sign in again.' })

    let body = req.body
    if (typeof body === 'string') { try { body = JSON.parse(body) } catch { body = {} } }
    const leagueId = body?.leagueId
    if (!leagueId) return res.status(400).json({ error: 'Missing league' })

    const { data: member, error: memberErr } = await sb.from('league_members').select('role')
      .eq('league_id', leagueId).eq('user_id', auth.user.id).maybeSingle()
    if (memberErr) throw new Error(memberErr.message)
    if (member?.role !== 'commissioner') return res.status(403).json({ error: 'Only the league commissioner can upgrade the league' })

    const { data: status, error: statusErr } = await sb.rpc('league_billing_status', { p_league: leagueId })
    if (statusErr) throw new Error(statusErr.message)
    // a free-tier league may upgrade ahead of time too (to turn on more teams, custom scoring or IDP)
    if (status.paid) return res.status(409).json({ error: 'This league is already upgraded for the season' })

    const { data: league } = await sb.from('leagues').select('name').eq('id', leagueId).single()
    const base = appUrl(req)
    const session = await createCheckoutSession({
      amountCents: status.price_cents,
      productName: `Unlocked upgrade: ${league?.name ?? 'your league'}, ${status.season} season`,
      successUrl: `${base}/?upgraded=1`,
      cancelUrl: `${base}/?upgraded=0`,
      email: auth.user.email,
      clientReferenceId: leagueId,
      metadata: { kind: 'league', league_id: leagueId, season: String(status.season), user_id: auth.user.id },
    })
    return res.status(200).json({ url: session.url })
  } catch (e) {
    console.error(e)
    return res.status(500).json({ error: String(e?.message || e) })
  }
}
