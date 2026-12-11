/** "Q3 4:12 @NYG" with a football when the player's team has the ball. */
export default function GameLine({ player, live, text, right }) {
  if (!live) return text
  const opp = (player.opp ?? '').replace('@ ', '@')
  const ball = player.position !== 'DEF' && live.ball === player.nfl_team
  return (
    <span className={`inline-flex max-w-full items-center gap-1 align-bottom ${right ? 'flex-row-reverse' : ''}`}>
      <span className="shrink-0 whitespace-nowrap font-semibold text-alive">{live.text}</span>
      <span className="hidden truncate sm:inline">{opp}</span>
      {ball && (
        <svg role="img" aria-label="Has the ball" viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0">
          <title>Has the ball</title>
          <g transform="rotate(-35 8 8)">
            <path d="M0.5 8C3.5 2.8 12.5 2.8 15.5 8C12.5 13.2 3.5 13.2 0.5 8Z" fill="#8a4b22" />
            <path d="M5 8h6M6.5 6.7v2.6M8 6.7v2.6M9.5 6.7v2.6" stroke="#fff" strokeWidth="0.9" fill="none" />
          </g>
        </svg>
      )}
    </span>
  )
}
