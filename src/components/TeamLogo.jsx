import { useState } from 'react'
import { teamLogo } from '../lib/nfl'

/** Small NFL team logo. Falls back to the team abbreviation if the image can't load; nothing for a player with no team. */
export default function TeamLogo({ abbr, size = 20, className = '' }) {
  const [failed, setFailed] = useState(false)
  const src = teamLogo(abbr)
  if (!src) return null
  // if the logo can't load, show the team abbreviation in a gray circle instead of leaving a hole
  if (failed) {
    return (
      <span className={`inline-flex shrink-0 items-center justify-center rounded-full bg-mist text-[10px] font-semibold text-muted ${className}`}
        style={{ width: size, height: size }} aria-hidden="true">{String(abbr).slice(0, 3)}</span>
    )
  }
  return (
    <img
      src={src} alt="" width={size} height={size} loading="lazy"
      onError={() => setFailed(true)}
      className={`inline-block shrink-0 object-contain ${className}`}
      style={{ width: size, height: size }}
    />
  )
}
