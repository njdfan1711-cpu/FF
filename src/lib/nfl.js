// ESPN's public logo CDN (same source the Survivor pool uses). Abbreviations come from ESPN itself, so lowercase matches the file names.
export const teamLogo = (abbr) => (abbr ? `https://a.espncdn.com/i/teamlogos/nfl/500/${String(abbr).toLowerCase()}.png` : null)

// Red status pills. "injury_status" is stored on the player; BYE is worked out from the schedule.
export const STATUS_INFO = {
  Q: 'Questionable',
  D: 'Doubtful',
  O: 'Out',
  IR: 'Injured reserve',
  PUP: 'Physically unable to perform',
  SUSP: 'Suspended',
  BYE: 'Bye week',
}
