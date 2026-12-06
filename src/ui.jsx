import { createContext, useCallback, useContext, useState } from 'react'

// ---------------------------------------------------------------- context
export const LeagueContext = createContext(null)
export const useLeague = () => useContext(LeagueContext)

// ---------------------------------------------------------------- async helper
/** Wraps an async action with busy / error / success state. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const run = useCallback(async (fn, successMsg = 'Saved') => {
    setBusy(true)
    setError('')
    setDone('')
    try {
      const r = await fn()
      setDone(successMsg)
      return r === undefined ? true : r
    } catch (e) {
      setError(e?.message || String(e))
      return false
    } finally {
      setBusy(false)
    }
  }, [])
  return { busy, error, done, run, setError, setDone }
}

// ---------------------------------------------------------------- layout
export function Card({ title, subtitle, action, children, className = '' }) {
  return (
    <section className={`ff-card rounded-xl border border-line bg-paper p-4 sm:p-5 ${className}`}>
      {(title || action) && (
        <div className="ff-card-head mb-3 flex items-start justify-between gap-3">
          <div>
            {title && <h2 className="ff-card-title font-display text-lg font-medium tracking-wide text-ink">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-sm text-muted">{subtitle}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

/** Round profile picture, or the person's initials when there is no photo. */
export function Avatar({ url, name = '', size = 36 }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?'
  const box = { width: size, height: size, fontSize: Math.max(11, size * 0.4) }
  return url ? (
    <img src={url} alt="" style={box} className="shrink-0 rounded-full border border-line object-cover" />
  ) : (
    <span style={box} aria-hidden="true" className="inline-flex shrink-0 items-center justify-center rounded-full bg-brand-soft font-display text-brand-dark">
      {initials}
    </span>
  )
}

/** Banner-style heading that makes each group of settings easy to spot: a filled pill plus a rule. */
export function SectionHeading({ children }) {
  return (
    <div className="mb-3 flex items-center gap-3">
      <h3 className="shrink-0 rounded-full bg-brand px-4 py-1 font-display text-sm font-medium uppercase tracking-wider text-white">
        {children}
      </h3>
      <span aria-hidden="true" className="h-px flex-1 bg-line" />
    </div>
  )
}

export function Stack({ children, className = '' }) {
  return <div className={`ff-stack space-y-4 ${className}`}>{children}</div>
}

export function Empty({ children }) {
  return <p className="rounded-lg bg-mist px-3 py-4 text-center text-sm text-muted">{children}</p>
}

export function Spinner({ label = 'Loading' }) {
  return <p className="py-8 text-center text-sm text-muted" role="status">{label}…</p>
}

// ---------------------------------------------------------------- controls
const VARIANTS = {
  primary: 'border-brand bg-brand text-white hover:bg-brand-dark',
  secondary: 'border-line bg-paper text-ink hover:bg-brand-soft',
  danger: 'border-out bg-out text-white hover:opacity-90',
  ghost: 'border-transparent bg-transparent text-brand hover:bg-brand-soft',
}

export function Button({ variant = 'primary', small = false, className = '', type = 'button', ...props }) {
  return (
    <button
      type={type}
      {...props}
      className={`rounded-full border font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        small ? 'px-3 py-1.5 text-sm' : 'px-5 py-2.5 text-sm'
      } ${VARIANTS[variant]} ${className}`}
    />
  )
}

export function Tabs({ tabs, value, onChange, className = '' }) {
  return (
    <div
      role="tablist"
      className={`-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0 ${className}`}
    >
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          type="button"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={`shrink-0 rounded-full border px-4 py-2 text-sm font-medium transition-colors ${
            value === t.id
              ? 'border-brand bg-brand text-white'
              : 'border-line bg-paper text-ink hover:bg-brand-soft'
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  )
}

export const inputCls =
  'w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink placeholder:text-muted/70 focus:border-brand disabled:bg-mist disabled:text-muted'

export function Field({ label, hint, children, className = '' }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-sm font-medium text-ink">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  )
}

export function TextInput(props) {
  return <input {...props} className={`${inputCls} ${props.className || ''}`} />
}

export function NumInput({ value, onChange, step = 'any', ...props }) {
  return (
    <input
      type="number"
      inputMode="decimal"
      step={step}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      {...props}
      className={`${inputCls} ${props.className || ''}`}
    />
  )
}

export function Select({ children, ...props }) {
  return (
    <select {...props} className={`${inputCls} ${props.className || ''}`}>
      {children}
    </select>
  )
}

export function Toggle({ checked, onChange, label, hint, disabled }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <div className="text-sm font-medium text-ink">{label}</div>
        {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full border transition-colors disabled:opacity-50 ${
          checked ? 'border-brand bg-brand' : 'border-line bg-mist'
        }`}
      >
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
            checked ? 'left-[22px]' : 'left-0.5'
          }`}
        />
      </button>
    </div>
  )
}

// ---------------------------------------------------------------- feedback
const TONES = {
  error: 'border-out/30 bg-out-soft text-out',
  success: 'border-alive/30 bg-alive-soft text-alive',
  info: 'border-brand/20 bg-brand-soft text-brand-dark',
  warn: 'border-gold/30 bg-gold-soft text-gold',
}

export function Notice({ tone = 'info', children }) {
  if (!children) return null
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`rounded-lg border px-3 py-2 text-sm ${TONES[tone]}`}
    >
      {children}
    </div>
  )
}

export function ActionStatus({ error, done }) {
  return (
    <>
      <Notice tone="error">{error}</Notice>
      <Notice tone="success">{done}</Notice>
    </>
  )
}

const BADGE = {
  neutral: 'bg-mist text-muted',
  brand: 'bg-brand-soft text-brand-dark',
  alive: 'bg-alive-soft text-alive',
  out: 'bg-out-soft text-out',
  gold: 'bg-gold-soft text-gold',
}
export function Badge({ tone = 'neutral', children }) {
  return (
    <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium ${BADGE[tone]}`}>
      {children}
    </span>
  )
}
