import { useState } from 'react'
import { teamLogo } from '../lib/nfl'

/** Small NFL team logo. Disappears quietly if the image can't load or the player has no team. */
export default function TeamLogo({ abbr, size = 20, className = '' }) {
  const [failed, setFailed] = useState(false)
  const src = teamLogo(abbr)
  if (!src || failed) return null
  return (
    <img
      src={src} alt="" width={size} height={size} loading="lazy"
      onError={() => setFailed(true)}
      className={`inline-block shrink-0 object-contain ${className}`}
      style={{ width: size, height: size }}
    />
  )
}
