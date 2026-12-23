// Unlocked's own rankings. No outside list: everything comes from last season's box scores and next season's schedule.
//   1. Points per game, with each game adjusted for how generous that opponent was to the position
//   2. Availability: games played, pulled toward a typical season so one injury does not define a player
//   3. Next season's opponents (neutral until the schedule is loaded)
//   4. Competition: did teammates at his position leave or arrive?
//   5. Value over replacement, so positions can be compared on one board

export const DEFAULT_WEIGHTS = { pastSos: 0.5, nextSos: 0.25, competition: 0.25 } // 0 = ignore, 1 = full effect

// Rookie baselines: average first-season fantasy points (weeks 1-17 scale) for players drafted 2015-2025, busts included.
// Source: nflverse draft and season stats (CC BY 4.0). Columns: [standard, PPR] by overall pick 1-10, 11-32, 33-64, 65-105, 106+.
const PICK_LIMITS = [10, 32, 64, 105, Infinity]
export const ROOKIE_BASE = {
  QB: [[164, 164], [140, 140], [82, 82], [25, 25], [17, 17]],
  RB: [[201, 251], [115, 143], [104, 127], [72, 91], [32, 40]],
  WR: [[93, 146], [77, 117], [67, 101], [39, 60], [16, 25]],
  TE: [[83, 132], [80, 131], [40, 66], [24, 38], [14, 22]],
}
const TYPICAL_VACATED = 0.3 // share of last year's work a team normally has to replace (our assumption)

const SEASON_GAMES = 16      // fantasy-relevant games (weeks 1-17 with one bye)
const TYPICAL_PLAYED = 14
const AVAIL_PRIOR = 8        // how strongly games played is pulled toward typical
const SMALL_SAMPLE = 4       // games of a typical-backup average blended in
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const sum = (a) => a.reduce((t, v) => t + v, 0)
const mean = (a) => (a.length ? sum(a) / a.length : 0)

/** Points each defense allowed to each position per game, as a multiple of the league average. */
export function defenseFactors(rows) {
  const byGame = new Map() // defense|pos|week -> points
  for (const r of rows) {
    if (!r.opp) continue
    const k = `${r.opp}|${r.pos}|${r.week}`
    byGame.set(k, (byGame.get(k) ?? 0) + r.pts)
  }
  const tot = new Map(), league = new Map()
  for (const [k, pts] of byGame) {
    const [def, pos, week] = k.split('|')
    const t = tot.get(`${def}|${pos}`) ?? { sum: 0, n: 0, weeks: new Map() }
    t.sum += pts; t.n += 1; t.weeks.set(Number(week), pts)
    tot.set(`${def}|${pos}`, t)
    const l = league.get(pos) ?? { sum: 0, n: 0 }
    l.sum += pts; l.n += 1
    league.set(pos, l)
  }
  /** skipWeek leaves out the game being judged, so a big day does not make its own opponent look easy */
  return (def, pos, skipWeek) => {
    const t = tot.get(`${def}|${pos}`), l = league.get(pos)
    if (!t || !l || l.sum <= 0) return 1
    const avg = l.sum / l.n
    let total = t.sum, n = t.n
    if (skipWeek != null && t.weeks.has(skipWeek)) { total -= t.weeks.get(skipWeek); n -= 1 }
    // 4 average games mixed in: one season of defense numbers is noisy
    return clamp((total + 4 * avg) / (n + 4) / avg, 0.7, 1.3)
  }
}

export function buildRankings(data, { teams = 12, weights = DEFAULT_WEIGHTS, rec = 1 } = {}) {
  const info = new Map((data.players ?? []).map((p) => [p.id, p]))
  const rows = []
  for (const [id, week, opp, pts, touches, team] of data.games ?? []) {
    const p = info.get(id)
    if (p) rows.push({ id, week, opp, pts: Number(pts), touches: Number(touches), team, pos: p.pos })
  }
  const factor = defenseFactors(rows)
  const mine = new Map()
  for (const r of rows) (mine.get(r.id) ?? mine.set(r.id, []).get(r.id)).push(r)

  // next season's opponents by team
  const next = new Map()
  for (const [, home, away] of data.next_games ?? []) {
    ;(next.get(home) ?? next.set(home, []).get(home)).push(away)
    ;(next.get(away) ?? next.set(away, []).get(away)).push(home)
  }

  // average work per game, and the team each player finished last season with
  const work = new Map(), lastTeam = new Map()
  for (const [id, list] of mine) {
    work.set(id, mean(list.map((r) => r.touches)))
    lastTeam.set(id, list.reduce((a, b) => (b.week > a.week ? b : a)).team)
  }
  const room = new Map(), roomNow = new Map() // team|pos -> player ids, last season and today
  for (const id of mine.keys()) {
    const p = info.get(id)
    const then = `${lastTeam.get(id)}|${p.pos}`, now = `${p.team}|${p.pos}`
    ;(room.get(then) ?? room.set(then, []).get(then)).push(id)
    ;(roomNow.get(now) ?? roomNow.set(now, []).get(now)).push(id)
  }
  const others = (map, key, id) => sum((map.get(key) ?? []).filter((x) => x !== id).map((x) => work.get(x)))

  // the typical backup at each position, used to steady small samples
  const backup = {}
  for (const pos of ['QB', 'RB', 'WR', 'TE', 'K', 'DEF']) {
    const avgs = [...mine].filter(([id]) => info.get(id).pos === pos).map(([, l]) => mean(l.map((r) => r.pts))).sort((a, b) => a - b)
    backup[pos] = avgs[Math.floor(avgs.length * 0.35)] ?? 0
  }

  const list = [...mine].map(([id, games]) => {
    const p = info.get(id)
    const n = games.length
    const rawPpg = mean(games.map((r) => r.pts))
    const adjPpg = mean(games.map((r) => r.pts / (r.opp ? factor(r.opp, p.pos, r.week) ** weights.pastSos : 1)))
    const ppg = (adjPpg * n + backup[p.pos] * SMALL_SAMPLE) / (n + SMALL_SAMPLE)
    const expected = p.pos === 'DEF' ? SEASON_GAMES : SEASON_GAMES * ((n + AVAIL_PRIOR * (TYPICAL_PLAYED / SEASON_GAMES)) / (SEASON_GAMES + AVAIL_PRIOR))
    const opps = next.get(p.team) ?? []
    const nextFactor = opps.length ? mean(opps.map((o) => factor(o, p.pos))) : 1
    const nextAdj = nextFactor ** weights.nextSos
    let compAdj = 1
    if (['RB', 'WR', 'TE'].includes(p.pos) && p.team && work.get(id) > 0) {
      const before = others(room, `${lastTeam.get(id)}|${p.pos}`, id)
      const after = others(roomNow, `${p.team}|${p.pos}`, id)
      compAdj = clamp(((work.get(id) + before) / (work.get(id) + after)) ** weights.competition, 0.85, 1.15)
    }
    // share of his position's work in games he played: low share = committee
    const share = ['RB', 'WR', 'TE'].includes(p.pos)
      ? (() => {
          const weeks = new Set(games.map((r) => `${r.week}|${r.team}`))
          const all = sum(rows.filter((r) => r.pos === p.pos && weeks.has(`${r.week}|${r.team}`)).map((r) => r.touches))
          return all ? sum(games.map((r) => r.touches)) / all : null
        })()
      : null
    // no team today = much less likely to play
    const projected = ppg * expected * nextAdj * compAdj * (p.team ? 1 : 0.4)
    return {
      id, name: p.name, pos: p.pos, team: p.team, injury: p.injury, games: n, ppg: rawPpg, adjPpg, expected,
      nextFactor: opps.length ? nextFactor : null, compAdj, share, projected,
    }
  })

  // rookies: what players drafted in that range have done, adjusted for the work open on their new team
  const known = new Set(list.map((p) => `${p.name.toLowerCase()}|${p.pos}`))
  for (const r of data.rookies ?? []) {
    if (!ROOKIE_BASE[r.pos] || known.has(`${r.name.toLowerCase()}|${r.pos}`)) continue
    const [std, ppr] = ROOKIE_BASE[r.pos][PICK_LIMITS.findIndex((max) => r.pick <= max)]
    let vacated = null
    if (r.pos !== 'QB') {
      const before = room.get(`${r.team}|${r.pos}`) ?? []
      const all = sum(before.map((id) => work.get(id)))
      if (all > 0) vacated = sum(before.filter((id) => info.get(id).team !== r.team).map((id) => work.get(id))) / all
    }
    const compAdj = vacated == null ? 1 : clamp(1 + (vacated - TYPICAL_VACATED) * weights.competition, 0.85, 1.2)
    const opps = next.get(r.team) ?? []
    const nextFactor = opps.length ? mean(opps.map((o) => factor(o, r.pos))) : 1
    list.push({
      id: `rookie-${r.pick}`, name: r.name, pos: r.pos, team: r.team, rookie: true, pick: r.pick, games: 0,
      nextFactor: opps.length ? nextFactor : null, compAdj, vacated, share: null,
      projected: (std + (ppr - std) * rec) * compAdj * nextFactor ** weights.nextSos,
    })
  }

  // value over replacement: compare each player with the best one likely to be left on waivers
  const starters = { QB: 1, RB: 2.5, WR: 2.5, TE: 1, K: 1, DEF: 1 } // flex split between RB and WR
  const replacement = {}
  for (const pos of Object.keys(starters)) {
    const sorted = list.filter((p) => p.pos === pos).sort((a, b) => b.projected - a.projected)
    const depth = Math.round(teams * starters[pos] * (pos === 'RB' || pos === 'WR' ? 1.2 : 1))
    replacement[pos] = sorted[Math.min(depth, sorted.length - 1)]?.projected ?? 0
  }
  return list
    .map((p) => ({ ...p, value: (p.projected - replacement[p.pos]) * (p.pos === 'K' || p.pos === 'DEF' ? 0.35 : 1) }))
    .sort((a, b) => b.value - a.value || b.projected - a.projected)
    .map((p, i) => ({ ...p, rank: i + 1 }))
}
