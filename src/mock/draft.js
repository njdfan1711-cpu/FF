export const STARTERS = { QB: 1, RB: 2, WR: 2, TE: 1, K: 1, DEF: 1 }
const MAX = { QB: 2, RB: 7, WR: 7, TE: 2, K: 1, DEF: 1 }

/** Snake order: which team (0-based) makes overall pick number i (0-based). */
export function teamForPick(i, teams) {
  const round = Math.floor(i / teams), spot = i % teams
  return round % 2 ? teams - 1 - spot : spot
}

/** A computer team's choice: good value, filling holes, with some unpredictability. `available` is sorted by rank. */
export function botPick(available, roster, rounds, random = Math.random) {
  const have = {}
  for (const p of roster) have[p.pos] = (have[p.pos] ?? 0) + 1
  const left = rounds - roster.length
  const missing = Object.keys(STARTERS).filter((pos) => (have[pos] ?? 0) < STARTERS[pos])
  const holes = missing.reduce((t, pos) => t + STARTERS[pos] - (have[pos] ?? 0), 0)
  let pool = available.filter((p) => (have[p.pos] ?? 0) < MAX[p.pos])
  if (left <= holes) pool = pool.filter((p) => missing.includes(p.pos))          // last rounds: fill the lineup
  else if (left > 3) pool = pool.filter((p) => p.pos !== 'K' && p.pos !== 'DEF') // no early kickers or defenses
  if (!pool.length) pool = available
  const scored = pool.slice(0, 12).map((p, i) => ({
    p, w: Math.exp(-i / 2) * (missing.includes(p.pos) ? 1.6 : p.pos === 'QB' || p.pos === 'TE' ? 0.35 : 1),
  }))
  let roll = random() * scored.reduce((t, s) => t + s.w, 0)
  for (const s of scored) if ((roll -= s.w) <= 0) return s.p
  return scored[0].p
}
