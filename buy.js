// Vercel serverless function: POST /api/buy
// The "Buy" button on the marketing website posts a plain form here. It sends the buyer to Stripe Checkout for a prepaid
// upgrade code (no account needed to pay). After paying they land on /thanks.html, which shows the code.
import { appUrl, createCheckoutSession, serviceClient } from '../server/billing.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).send('POST only')
  try {
    const sb = serviceClient()
    const { data: cents, error } = await sb.rpc('unlocked_price_cents')
    if (error) throw new Error(error.message)
    const base = appUrl(req)
    const session = await createCheckoutSession({
      amountCents: cents,
      productName: 'Unlocked upgrade: one league, one season',
      successUrl: `${base}/thanks.html?session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: process.env.MARKETING_URL || base,
      metadata: { kind: 'code' },
    })
    res.setHeader('Location', session.url)
    return res.status(303).end()
  } catch (e) {
    console.error(e)
    return res.status(500).send(`Checkout is not available right now. ${String(e?.message || e)}`)
  }
}
