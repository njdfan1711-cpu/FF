import { STATUS_INFO } from '../lib/nfl'

/** Red pills for a player: Q / D / O / IR / PUP / SUSP from his injury status, plus BYE when his team is off this week. */
export default function StatusPills({ status, note, bye = false, className = '' }) {
  const codes = [status && STATUS_INFO[status] ? status : null, bye ? 'BYE' : null].filter(Boolean)
  if (codes.length === 0) return null
  return (
    <>
      {codes.map((c) => (
        <span
          key={c}
          title={c === 'BYE' || !note ? STATUS_INFO[c] : `${STATUS_INFO[c]}: ${note}`}
          className={`inline-flex items-center rounded-full border border-out/40 bg-out-soft px-2 py-px text-[11px] font-semibold leading-4 text-out ${className}`}
        >
          {c}
        </span>
      ))}
    </>
  )
}
