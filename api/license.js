// Vercel serverless function: GET /api/license?session_id=cs_...
// Used by /thanks.html after someone pays on the website. Asks Stripe whether that session was paid, then returns the
// upgrade code. The session id is long and random and only the buyer has it.
import { processPaidSession, serviceClient, stripeRequest } from '../server/billing.js'

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  const id = String(req.query?.session_id || '')
  if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(id)) return res.status(400).json({ error: 'Missing or invalid session' })
  try {
    const session = await stripeRequest(`/checkout/sessions/${id}`)
    if (session.metadata?.kind !== 'code') return res.status(404).json({ error: 'No upgrade code for this purchase' })
    if (session.payment_status !== 'paid') return res.status(200).json({ pending: true })
    const out = await processPaidSession(serviceClient(), session)
    return res.status(200).json({ code: out.code })
  } catch (e) {
    console.error(e)
    return res.status(500).json({ error: String(e?.message || e) })
  }
}
