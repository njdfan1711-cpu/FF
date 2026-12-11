// Turns ESPN's scoreboard into the small live feed the screens use: quarter, clock and who has the ball.
export function parseLive(json) {
  const out = []
  for (const ev of json?.events ?? []) {
    const comp = ev?.competitions?.[0]
    const st = ev?.status ?? comp?.status
    if (!comp || st?.type?.state !== 'in') continue
    const side = (s) => comp.competitors?.find((c) => c.homeAway === s)
    const home = side('home'), away = side('away')
    if (!home || !away) continue
    const ball = comp.situation?.possession
    const owner = [home, away].find((c) => ball != null && String(c.team?.id) === String(ball))
    const q = st.period > 4 ? 'OT' : `Q${st.period}`
    const text = st.type.name === 'STATUS_HALFTIME' ? 'Half'
      : st.type.name === 'STATUS_END_PERIOD' ? `End ${q}`
      : `${q} ${st.displayClock ?? ''}`.trim()
    out.push({
      season: Number(ev.season?.year ?? json?.season?.year),
      week: Number(ev.week?.number ?? json?.week?.number),
      seasonType: Number(ev.season?.type ?? json?.season?.type ?? 2),
      teams: [home.team?.abbreviation, away.team?.abbreviation],
      text,
      // nobody "has the ball" at halftime or between quarters
      ball: text.startsWith('Q') || text.startsWith('OT') ? owner?.team?.abbreviation ?? null : null,
    })
  }
  return out
}
