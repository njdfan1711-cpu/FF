// Golf scoring. Pools store only the values the organizer changed; everything else uses these defaults.
export const GROUPS = [
  { title: 'Holes (automatic)', items: [
    ['albatross', 'Albatross', 13], ['eagle', 'Eagle', 8], ['birdie', 'Birdie', 3], ['par', 'Par', 0.5],
    ['bogey', 'Bogey', -0.5], ['double_bogey', 'Double bogey', -1], ['triple_plus', 'Triple bogey or worse', -2],
    ['hole_in_one', 'Hole in one (added to eagle or albatross)', 10],
  ] },
  { title: 'Rounds and finish (automatic)', items: [
    ['bogey_free_round', 'Bogey-free round', 3], ['birdie_streak', 'Three or more under par in a row (per round)', 3],
    ['made_cut', 'Made the cut', 3], ['missed_cut', 'Missed cut', -5], ['withdrew', 'Withdrew', -5],
    ['win', 'Win', 30], ['top5', 'Finish 2nd to 5th', 14], ['top10', 'Finish 6th to 10th', 7], ['top25', 'Finish 11th to 25th', 3],
  ] },
  { title: 'Entered by the organizer', manual: true, items: [
    ['three_putt', 'Three-putt', -1], ['bunker', 'Bunker or sand trap', -0.5], ['water', 'Water hazard', -1],
    ['out_of_bounds', 'Out of bounds', -1], ['unplayable', 'Unplayable lie', -1],
  ] },
]
const ITEMS = GROUPS.flatMap((g) => g.items)

/** Every scoring item for a pool, including the organizer's own extra items. */
export function rules(scoring = {}) {
  return [
    ...ITEMS.map(([key, label, points]) => ({ key, label, points: Number(scoring[key] ?? points) })),
    ...(scoring.custom || []).map((c) => ({ key: c.key, label: c.label, points: Number(c.points) || 0, custom: true })),
  ]
}

const round = (n) => Math.round(n * 100) / 100

export function golferScore(stats, adjustments, list) {
  const lines = []
  for (const r of list) {
    const qty = (stats?.[r.key] || 0) + (adjustments?.[r.key] || 0)
    if (qty && r.points) lines.push({ ...r, qty, total: round(qty * r.points) })
  }
  return { lines, total: round(lines.reduce((s, l) => s + l.total, 0)) }
}

/** Scores every pick, then each entry per tournament (best N) and for the pool (dropping the worst). */
export function standings(pool) {
  const list = rules(pool.scoring)
  const adj = {}
  for (const a of pool.adjustments) (adj[`${a.event_id}|${a.player_id}`] ||= {})[a.stat] = a.qty
  const rows = pool.entries.map((entry) => {
    const byEvent = {}
    for (const ev of pool.events) {
      const golfers = pool.picks
        .filter((p) => p.user_id === entry.user_id && p.event_id === ev.id)
        .map((p) => ({ ...p, ...golferScore(p.stats, adj[`${ev.id}|${p.player_id}`], list) }))
        .sort((a, b) => b.total - a.total)
      const counted = golfers.slice(0, pool.count_best || golfers.length)
      golfers.forEach((g, i) => { g.counts = i < counted.length })
      byEvent[ev.id] = { golfers, total: round(counted.reduce((s, g) => s + g.total, 0)) }
    }
    // only finished tournaments can be dropped; a missed one counts as zero
    const done = pool.events.filter((e) => e.status === 'post').map((e) => byEvent[e.id]).sort((a, b) => a.total - b.total)
    done.slice(0, pool.drop_worst).forEach((e) => { e.dropped = true })
    const total = round(Object.values(byEvent).filter((e) => !e.dropped).reduce((s, e) => s + e.total, 0))
    return { ...entry, byEvent, total }
  })
  rows.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
  rows.forEach((r, i) => { r.rank = i && rows[i - 1].total === r.total ? rows[i - 1].rank : i + 1 })
  return rows
}
