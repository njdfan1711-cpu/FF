import { useEffect, useState } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { Button } from '../ui'

const whenText = (iso) => {
  if (!iso) return ''
  const d = new Date(iso)
  return d.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}

/** One line per trade waiting on me. */
export function alertText(a) {
  const items = `${a.item_count} item${a.item_count === 1 ? '' : 's'}`
  return a.kind === 'respond'
    ? `${a.proposer_name} offered you a trade (${items}). Accept or decline by ${whenText(a.expires_at)}.`
    : `${a.proposer_name} and ${a.partner_name} agreed to a trade (${items}). Approve or reject it by ${whenText(a.expires_at)}.`
}

/** Yellow banner under the tabs while a trade is waiting on me. */
export function TradeBanner({ alerts, onReview }) {
  if (!alerts.length) return null
  return (
    <div role="status" className="ff-bleed mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gold/40 bg-gold-soft px-3 py-2.5 text-sm text-gold">
      <div className="flex min-w-0 items-start gap-2">
        <ArrowLeftRight size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <div className="font-semibold">{alerts.length === 1 ? 'A trade needs your answer' : `${alerts.length} trades need your answer`}</div>
          <ul className="mt-0.5 space-y-0.5">{alerts.map((a) => <li key={a.trade_id}>{alertText(a)}</li>)}</ul>
        </div>
      </div>
      <Button small onClick={onReview}>Review trade{alerts.length > 1 ? 's' : ''}</Button>
    </div>
  )
}

/** Shown once per browser session for each new set of waiting trades. Review goes to the Trades tab, Later closes it. */
export function TradePopup({ alerts, userId, onReview, windowText = '2 days' }) {
  const key = `ff-trade-popup:${userId}:${alerts.map((a) => a.trade_id).sort().join(',')}`
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!alerts.length) { setOpen(false); return }
    let seen = false
    try { seen = sessionStorage.getItem(key) === '1' } catch { /* private mode: just show it */ }
    setOpen(!seen)
  }, [key, alerts.length])

  const close = () => {
    try { sessionStorage.setItem(key, '1') } catch { /* ignore */ }
    setOpen(false)
  }
  if (!open || !alerts.length) return null

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/50 sm:items-center sm:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div role="dialog" aria-modal="true" aria-label="Trade waiting for you" className="w-full max-w-md rounded-t-2xl border border-line bg-paper p-5 shadow-xl sm:rounded-2xl">
        <div className="flex items-center gap-2 text-gold">
          <ArrowLeftRight size={20} aria-hidden="true" />
          <h2 className="font-display text-xl tracking-wide text-ink">{alerts.length === 1 ? 'A trade is waiting for you' : `${alerts.length} trades are waiting for you`}</h2>
        </div>
        <ul className="mt-3 space-y-2 text-sm text-ink">
          {alerts.map((a) => <li key={a.trade_id} className="rounded-lg bg-mist p-2.5">{alertText(a)}</li>)}
        </ul>
        <p className="mt-3 text-xs text-muted">A trade that isn’t answered within {windowText} is cancelled automatically.</p>
        <div className="mt-4 flex gap-2">
          <Button onClick={() => { close(); onReview() }}>Review trade{alerts.length > 1 ? 's' : ''}</Button>
          <Button variant="ghost" onClick={close}>Later</Button>
        </div>
      </div>
    </div>
  )
}
