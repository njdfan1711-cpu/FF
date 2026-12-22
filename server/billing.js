// Shared helpers for the payment functions in /api (checkout, buy, license, stripe-webhook).
// Talks to Stripe's REST API directly, so there is no extra package to install.
import crypto from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

const STRIPE_API = 'https://api.stripe.com/v1'

/** The Supabase client that can write the billing tables. Only ever used on the server. */
export function serviceClient() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('Missing SUPABASE_SERVICE_ROLE_KEY or project URL in Vercel environment variables')
  return createClient(url, key, { auth: { persistSession: false } })
}

export function requireStripeKey() {
  const key = process.env.STRIPE_SECRET_KEY
  if (!key) throw new Error('Payments are not set up yet: add STRIPE_SECRET_KEY in Vercel environment variables')
  return key
}

/** Where Stripe sends people back to. Set APP_URL in Vercel (for example https://unlocked.vercel.app). */
export function appUrl(req) {
  const fromEnv = (process.env.APP_URL || '').replace(/\/+$/, '')
  if (fromEnv) return fromEnv
  const host = req?.headers?.['x-forwarded-host'] || req?.headers?.host
  return host ? `https://${host}` : ''
}

/** Stripe wants form-encoded bodies with brackets: { a: [{ b: 1 }] } becomes a[0][b]=1 */
export function encodeForm(obj, prefix = '', out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue
    const key = prefix ? `${prefix}[${k}]` : k
    if (Array.isArray(v)) v.forEach((item, i) => (item && typeof item === 'object' ? encodeForm(item, `${key}[${i}]`, out) : out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(item)}`)))
    else if (typeof v === 'object') encodeForm(v, key, out)
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(v)}`)
  }
  return out.join('&')
}

export async function stripeRequest(path, { method = 'GET', form } = {}, fetchImpl = fetch) {
  const res = await fetchImpl(`${STRIPE_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${requireStripeKey()}`,
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: form ? encodeForm(form) : undefined,
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error?.message || `Stripe request failed (${res.status})`)
  return body
}

/** A Stripe Checkout page for a one-time payment. The price is decided on the server, never by the browser. */
export function createCheckoutSession({ amountCents, productName, successUrl, cancelUrl, metadata, email, clientReferenceId }, fetchImpl) {
  return stripeRequest('/checkout/sessions', {
    method: 'POST',
    form: {
      mode: 'payment',
      success_url: successUrl,
      cancel_url: cancelUrl,
      client_reference_id: clientReferenceId,
      customer_email: email,
      line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: amountCents, product_data: { name: productName } } }],
      metadata,
      payment_intent_data: { metadata, description: productName },
    },
  }, fetchImpl)
}

/**
 * Checks that a webhook really came from Stripe: HMAC-SHA256 of "<timestamp>.<raw body>" with the webhook signing secret.
 * `header` is the Stripe-Signature header; events older than 5 minutes are refused.
 */
export function verifyStripeSignature(rawBody, header, secret, { toleranceSec = 300, now = Date.now() } = {}) {
  if (!rawBody || !header || !secret) return false
  const parts = String(header).split(',').map((p) => p.trim().split('='))
  const t = parts.find(([k]) => k === 't')?.[1]
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v)
  if (!t || sigs.length === 0) return false
  if (Math.abs(now / 1000 - Number(t)) > toleranceSec) return false
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')
  const exp = Buffer.from(expected, 'hex')
  return sigs.some((s) => {
    const got = Buffer.from(s, 'hex')
    return got.length === exp.length && crypto.timingSafeEqual(got, exp)
  })
}

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // no 0/O, 1/I/L

/** A random upgrade code such as UNLK-7KQ2-M9XD-4TPC-HW3R (about 80 bits, cannot be guessed). */
export function newLicenseCode(randomInt = crypto.randomInt) {
  const group = () => Array.from({ length: 4 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('')
  return `UNLK-${group()}-${group()}-${group()}-${group()}`
}

/** Records a paid Checkout Session in the database. Safe to run twice for the same session. */
export async function processPaidSession(sb, session) {
  const kind = session?.metadata?.kind
  if (session?.payment_status !== 'paid') return { ok: false, reason: 'not_paid' }
  if (kind === 'league') {
    const { league_id: league, season, user_id: user } = session.metadata
    if (!league || !season) throw new Error(`Session ${session.id} is missing league details`)
    const { data, error } = await sb.rpc('billing_grant_league', {
      p_session: session.id, p_league: league, p_season: Number(season), p_user: user || null,
      p_amount: session.amount_total ?? null, p_currency: session.currency ?? 'usd',
    })
    if (error) throw new Error(error.message)
    return { ok: true, kind, result: data }
  }
  if (kind === 'code') {
    const { data, error } = await sb.rpc('billing_issue_code', {
      p_session: session.id, p_code: newLicenseCode(), p_amount: session.amount_total ?? null,
      p_email: session.customer_details?.email || session.customer_email || null,
    })
    if (error) throw new Error(error.message)
    return { ok: true, kind, code: data }
  }
  return { ok: false, reason: 'unknown_kind' }
}
