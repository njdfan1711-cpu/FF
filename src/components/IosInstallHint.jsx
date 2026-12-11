import { useState } from 'react'
import { X } from 'lucide-react'

const KEY = 'ff-ios-hint-closed'
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const installed = () => window.navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches
const wasClosed = () => { try { return localStorage.getItem(KEY) === '1' } catch { return false } }

/** iPhones have no install prompt, so say how to add the app to the Home Screen. */
export default function IosInstallHint() {
  const [show, setShow] = useState(() => isIos() && !installed() && !wasClosed())
  if (!show) return null
  const close = () => {
    try { localStorage.setItem(KEY, '1') } catch { /* private mode */ }
    setShow(false)
  }
  return (
    <div role="status" className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-brand/30 bg-brand-soft px-3 py-2.5 text-sm">
      <div><span className="font-semibold">Get the app on your iPhone:</span> in Safari, tap Share, then “Add to Home Screen”.</div>
      <button type="button" aria-label="Dismiss" onClick={close} className="rounded p-1 text-muted"><X size={16} /></button>
    </div>
  )
}
