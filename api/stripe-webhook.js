// Vercel serverless function: POST /api/stripe-webhook
// Stripe calls this after a payment. It is the ONLY thing that unlocks a paid league, so the request must carry a valid
// Stripe signature (STRIPE_WEBHOOK_SECRET). The browser's "payment finished" redirect is never trusted.
import { processPaidSession, serviceClient, verifyStripeSignature } from '../server/billing.js'

export const config = { api: { bodyParser: false } }   // the signature is computed over the exact raw bytes

async function readRaw(req) {
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8')
  if (typeof req.body === 'string') return req.body
  const chunks = []
  for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c)
  return Buffer.concat(chunks).toString('utf8')
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })
  const secret = process.env.STRIPE_WEBHOOK_SECRET
  if (!secret) return res.status(500).json({ error: 'STRIPE_WEBHOOK_SECRET is not set' })

  const raw = await readRaw(req)
  if (!verifyStripeSignature(raw, req.headers['stripe-signature'], secret)) {
    return res.status(400).json({ error: 'Invalid signature' })
  }

  let event
  try { event = JSON.parse(raw) } catch { return res.status(400).json({ error: 'Bad JSON' }) }

  try {
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      const out = await processPaidSession(serviceClient(), event.data.object)
      return res.status(200).json({ received: true, ...out })
    }
    return res.status(200).json({ received: true, ignored: event.type })
  } catch (e) {
    console.error(e)
    return res.status(500).json({ error: String(e?.message || e) })   // Stripe retries on a non-2xx answer
  }
}
