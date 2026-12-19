// ESPN provider adapter.
//
// This file is the ONLY place that knows about ESPN's response shapes. If ESPN changes (or you move
// to SportsDataIO / Goalserve later), rewrite this file so it still returns the same normalized
// objects and nothing else needs to change.
//
// These are ESPN's unofficial, undocumented public endpoints: fine for a private hobby league,
// not something to build a commercial product on.
//
// Team defense (DST) and field-goal distances are DERIVED from the box score + scoring plays, because
// ESPN doesn't publish them as fantasy stats. Anything the parser can't confirm is reported in
// `warnings` (shown in the NFL data tools) rather than silently guessed.

const BASE = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl'

export const STAT_KEYS = [
  'pass_yds', 'pass_td', 'pass_int', 'pass_sacked',
  'rush_att', 'rush_yds', 'rush_td',
  'rec', 'rec_yds', 'rec_td',
  'fum_lost',
  'fg_made', 'fg_att', 'xp_made', 'xp_att', 'two_pt', 'pass_cmp', 'pass_att', 'kr_yds', 'pr_yds',
  'fg_yds', 'fg_40_49', 'fg_50_plus',
  'def_sacks', 'def_int', 'def_fum_rec', 'def_safeties', 'def_tds', 'st_tds', 'def_blocked_kicks',
  'def_pts_allowed', 'def_yds_allowed',
  'idp_solo', 'idp_ast', 'idp_tfl', 'idp_sacks', 'idp_qb_hits', 'idp_pd', 'idp_int', 'idp_int_yds', 'idp_fum_rec', 'idp_td',
]

export const FANTASY_POSITIONS = new Set(['QB', 'RB', 'WR', 'TE', 'K'])
/** Individual defensive players (IDP): ESPN's DE/DT/NT are DL, OLB/ILB/MLB are LB, CB/S/FS/SS are DB. */
export const IDP_POSITIONS = new Set(['DL', 'LB', 'DB'])
export const ALL_POSITIONS = new Set([...FANTASY_POSITIONS, ...IDP_POSITIONS])

/** ESPN calls kickers "PK" and has FB/HB; fantasy leagues use K and RB. */
export function normPos(abbr) {
  const p = String(abbr ?? '').toUpperCase()
  if (p === 'PK') return 'K'
  if (p === 'FB' || p === 'HB') return 'RB'
  if (['DE', 'DT', 'NT', 'DL'].includes(p)) return 'DL'
  if (['OLB', 'ILB', 'MLB', 'LB'].includes(p)) return 'LB'
  if (['CB', 'S', 'FS', 'SS', 'DB'].includes(p)) return 'DB'
  return p
}

// ---------------------------------------------------------------- fetching

export async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`ESPN ${res.status} for ${url}`)
  return await res.json()
}

/** No options = ESPN's "current week". Pass year/seasontype/week for a specific week. */
export async function fetchScoreboard(opts = {}) {
  if (!opts.week) return parseScoreboard(await getJson(`${BASE}/scoreboard?limit=100`))
  const q = (yearParam) => {
    const p = new URLSearchParams({ seasontype: String(opts.seasontype ?? 2), week: String(opts.week), limit: '100' })
    if (opts.year) p.set(yearParam, String(opts.year))
    return `${BASE}/scoreboard?${p}`
  }
  let games = parseScoreboard(await getJson(q('season')))
  if (games.length === 0 && opts.year) games = parseScoreboard(await getJson(q('dates'))) // older ESPN param
  return games
}

/** knownKickers = { KC: '<player id>' } lets a kicker's line be built from the scoring plays if ESPN's box score leaves him out. */
export async function fetchGameStats(gameId, knownKickers = {}, lookupPositions = null) {
  const json = await getJson(`${BASE}/summary?event=${gameId}`)
  // ESPN's box score often leaves each player's position off, so positions come from our own player list
  const ids = boxscoreAthleteIds(json)
  const positionById = ids.length && lookupPositions ? await lookupPositions(ids) : {}
  return parseBoxscore(json, knownKickers, positionById)
}

/** Every athlete id that appears in a box score's passing, rushing, receiving and kicking groups. */
export function boxscoreAthleteIds(json) {
  const ids = new Set()
  for (const block of json?.boxscore?.players ?? []) {
    for (const cat of block?.statistics ?? []) {
      if (!['passing', 'rushing', 'receiving', 'kicking', 'fumbles', 'kickReturns', 'puntReturns'].includes(cat?.name)) continue
      for (const row of cat?.athletes ?? []) if (row?.athlete?.id) ids.add(String(row.athlete.id))
    }
  }
  return [...ids]
}

export async function fetchTeams() {
  return parseTeams(await getJson(`${BASE}/teams?limit=40`))
}

/** League-wide injury report -> { list: [{ id, status, note }], shape } (status is Q / D / O / IR / PUP / SUSP). */
export async function fetchInjuries() {
  const json = await getJson(`${BASE}/injuries`)
  return { list: parseInjuries(json), shape: describeShape(json) }
}

/** Fallback: every team's roster carries an injuries array per player. 32 requests, run 8 at a time. */
export async function fetchRosterInjuries() {
  const teams = await fetchTeams()
  const list = []
  let rosters = 0
  for (let i = 0; i < teams.length; i += 8) {
    const part = await Promise.allSettled(teams.slice(i, i + 8).map((t) => getJson(`${BASE}/teams/${t.id}/roster`)))
    for (const r of part) {
      if (r.status !== 'fulfilled') continue
      rosters++
      list.push(...parseRosterInjuries(r.value))
    }
  }
  return { list, rosters }
}

export async function fetchRoster(teamId, abbr) {
  return parseRoster(await getJson(`${BASE}/teams/${teamId}/roster`), abbr)
}

// ----------------------------------------------------------------- parsing

const num = (v) => {
  const x = parseInt(String(v ?? '').replace(/[^0-9-]/g, ''), 10)
  return Number.isFinite(x) ? x : 0
}
const dec = (v) => {
  const x = parseFloat(String(v ?? '').replace(/[^0-9.-]/g, ''))
  return Number.isFinite(x) ? x : 0
}
/** "18/27" -> [18, 27] */
const frac = (v) => {
  const [a, b] = String(v ?? '').split('/')
  return [num(a), num(b)]
}

export function parseScoreboard(json) {
  const out = []
  for (const ev of json?.events ?? []) {
    const comp = ev?.competitions?.[0]
    if (!comp) continue
    const home = comp.competitors?.find((c) => c.homeAway === 'home')
    const away = comp.competitors?.find((c) => c.homeAway === 'away')
    if (!home || !away) continue
    const st = ev.status ?? comp.status ?? {}
    const state = st?.type?.state
    out.push({
      id: String(ev.id),
      season: num(ev.season?.year ?? json?.season?.year),
      season_type: num(ev.season?.type ?? json?.season?.type) || 2,
      week: num(ev.week?.number ?? json?.week?.number),
      kickoff_time: new Date(ev.date).toISOString(),
      status: state === 'in' || state === 'post' ? state : 'pre',
      status_detail: st?.type?.detail ?? st?.type?.shortDetail ?? null,
      period: typeof st?.period === 'number' ? st.period : null,
      clock: st?.displayClock ?? null,
      home_abbr: home.team?.abbreviation,
      away_abbr: away.team?.abbreviation,
      home_score: num(home.score),
      away_score: num(away.score),
    })
  }
  return out
}

/** /teams -> [{ id, abbr, name }] */
export function parseTeams(json) {
  const raw = json?.sports?.[0]?.leagues?.[0]?.teams ?? json?.teams ?? []
  return raw
    .map((t) => t?.team ?? t)
    .filter((t) => t?.id && t?.abbreviation)
    .map((t) => ({ id: String(t.id), abbr: t.abbreviation, name: t.displayName ?? t.name ?? t.abbreviation }))
}

/** /teams/{id}/roster -> fantasy-relevant players only (QB/RB/WR/TE/K, plus the IDP positions DL/LB/DB). Handles grouped or flat shapes. */
export function parseRoster(json, abbr) {
  const items = []
  for (const g of json?.athletes ?? []) {
    if (Array.isArray(g?.items)) items.push(...g.items)
    else if (g?.id) items.push(g)
  }
  const out = []
  for (const a of items) {
    const pos = normPos(a?.position?.abbreviation)
    if (!a?.id || !ALL_POSITIONS.has(pos)) continue
    out.push({
      id: String(a.id),
      full_name: a.fullName ?? a.displayName ?? 'Unknown',
      position: pos,
      nfl_team: abbr,
      experience: Number.isFinite(Number(a?.experience?.years)) ? Number(a.experience.years) : null,   // 0 = rookie
    })
  }
  return out
}

const idFromRef = (ref) => /athletes\/(\d+)/.exec(String(ref ?? ''))?.[1]

/** ESPN status words (a string, or a { name, type, description } object) -> the short codes shown as red pills. Anything else (e.g. "Active") is not flagged. */
export function normInjury(input) {
  const raw = input && typeof input === 'object'
    ? [input.name, input.type, input.description, input.abbreviation].filter((x) => typeof x === 'string').join(' ')
    : input
  const t = String(raw ?? '').toLowerCase().replace(/[_-]+/g, ' ')
  if (!t.trim()) return null
  if (/suspen/.test(t)) return 'SUSP'
  if (/injured reserve|reserve.?injured|\bir\b/.test(t)) return 'IR'
  if (/\bpup\b|physically unable/.test(t)) return 'PUP'
  if (/doubtful/.test(t)) return 'D'
  if (/questionable|day ?to ?day/.test(t)) return 'Q'
  if (/\bout\b/.test(t)) return 'O'
  return null
}

/** A short description of what ESPN sent back, for error messages when nothing could be read from it. */
export function describeShape(json) {
  if (!json || typeof json !== 'object') return `the response was ${json === null ? 'empty' : typeof json}`
  const keys = Object.keys(json).slice(0, 10).join(', ') || 'none'
  const arr = Array.isArray(json.injuries) ? json.injuries : null
  const first = arr?.[0]
  return `top-level keys: ${keys}${arr ? `; "injuries" has ${arr.length} entries` : ''}${first && typeof first === 'object' ? `; first entry keys: ${Object.keys(first).slice(0, 10).join(', ')}` : ''}`
}

/**
 * /injuries -> one entry per injured player. Walks the whole response looking for records that have an athlete and a
 * status, so it still works if ESPN nests them differently. Reads the id from athlete.id, athleteId, or a $ref link.
 */
export function parseInjuries(json) {
  const out = []
  const seen = new Set()
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 8) return
    if (Array.isArray(node)) { for (const n of node) visit(n, depth + 1); return }
    const id = String(node.athlete?.id ?? node.athleteId ?? node.athlete_id ?? idFromRef(node.athlete?.$ref) ?? '')
    if (id && node.status != null) {
      if (!seen.has(id)) {
        seen.add(id)
        const d = node.details ?? {}
        const note = [d.type, d.detail].filter(Boolean).join(': ').slice(0, 120)
          || (typeof node.shortComment === 'string' ? node.shortComment.slice(0, 120) : '') || null
        const comment = [node.longComment, node.shortComment].find((x) => typeof x === 'string' && x.trim())
        out.push({ id, status: normInjury(node.status) ?? normInjury(node.type), note, comment: comment ? comment.trim().slice(0, 700) : null })
      }
      return
    }
    for (const v of Object.values(node)) visit(v, depth + 1)
  }
  visit(json, 0)
  return out
}

/** /teams/{id}/roster -> [{ id, status, note }] for every athlete (status comes from his injuries entry or his roster status). */
export function parseRosterInjuries(json) {
  const items = []
  for (const g of json?.athletes ?? []) {
    if (Array.isArray(g?.items)) items.push(...g.items)
    else if (g?.id) items.push(g)
  }
  const out = []
  for (const a of items) {
    if (!a?.id) continue
    const inj = Array.isArray(a.injuries) ? a.injuries[0] : null
    out.push({ id: String(a.id), status: normInjury(inj?.status) ?? normInjury(inj?.type) ?? normInjury(a.status), note: null })
  }
  return out
}

export const defId = (abbr) => `DEF-${abbr}`
export const defName = (teamName) => `${teamName} D/ST`

const blank = (player_id) => ({
  player_id,
  pass_yds: 0, pass_td: 0, pass_int: 0, pass_sacked: 0,
  rush_att: 0, rush_yds: 0, rush_td: 0,
  rec: 0, rec_yds: 0, rec_td: 0,
  fum_lost: 0,
  fg_made: 0, fg_att: 0, xp_made: 0, xp_att: 0, two_pt: 0, pass_cmp: 0, pass_att: 0, kr_yds: 0, pr_yds: 0,
  fg_yds: 0, fg_40_49: 0, fg_50_plus: 0,
  def_sacks: 0, def_int: 0, def_fum_rec: 0, def_safeties: 0, def_tds: 0, st_tds: 0, def_blocked_kicks: 0,
  def_pts_allowed: null, def_yds_allowed: null,
  idp_solo: 0, idp_ast: 0, idp_tfl: 0, idp_sacks: 0, idp_qb_hits: 0, idp_pd: 0, idp_int: 0, idp_int_yds: 0, idp_fum_rec: 0, idp_td: 0,
})

/** Classify one ESPN scoring play from its type/text and score change. */
export function classifyPlay(p, delta) {
  const type = String(p?.type?.text ?? '').toLowerCase()
  const text = `${type} ${String(p?.text ?? '')} ${String(p?.shortText ?? '')}`.toLowerCase()
  const t = type || text

  if (/\bsafety\b/.test(type) ||
      (/\bsafety\b/.test(text) && delta === 2 && !/conversion|two-point|2-pt/.test(text))) return 'safety'

  if (/touchdown/.test(text) || delta >= 6) {
    if (/(interception|fumble)/.test(t) && /(return|recover)/.test(t)) return 'def_td'
    if (/(kickoff|punt|blocked|missed field goal)/.test(t)) return 'st_td'
    return 'off'
  }
  if (/field goal/.test(text)) return 'fg'
  if (/(extra point|two point|two-point|2 pt|2-pt|conversion)/.test(type)) return 'pat'
  return 'off'
}

const TWO_PT = /two[- ]?point|2[- ]?pt|2pt|two pt/i
const FG_DIST = /(\d+)\s*(?:yd|yard)/i

/**
 * Parses ESPN's /summary payload. Player columns are looked up by LABEL (not position).
 * Returns { players, stats, warnings } where players/stats include one "DEF-<TEAM>" row per team.
 */
export function parseBoxscore(json, knownKickers = {}, positionById = {}) {
  const warnings = []
  const players = new Map()
  const stats = new Map()
  const teams = {}
  const teamOf = (abbr) => (teams[abbr] ??= {
    id: '', abbr, name: abbr, homeAway: null, ts: {},
    sacks: 0, hasSackCol: false, intsThrown: 0, fumLost: 0, kickers: [], cats: new Set(), unknown: new Map(), skill: new Map(),
  })

  for (const t of json?.boxscore?.teams ?? []) {
    const abbr = t?.team?.abbreviation
    if (!abbr) continue
    const T = teamOf(abbr)
    T.id = String(t.team.id ?? '')
    T.name = t.team.displayName ?? abbr
    T.homeAway = t.homeAway ?? null
    T.ts = Object.fromEntries((t.statistics ?? []).map((s) => [s.name, s.displayValue]))
  }

  // ---- player stat lines + per-team aggregates
  for (const block of json?.boxscore?.players ?? []) {
    const abbr = block?.team?.abbreviation
    if (!abbr) continue
    const T = teamOf(abbr)
    if (block.team.displayName && T.name === abbr) T.name = block.team.displayName

    for (const cat of block?.statistics ?? []) {
      if (cat?.name) T.cats.add(cat.name)
      const labels = cat?.labels ?? []
      for (const row of cat?.athletes ?? []) {
        const a = row?.athlete
        if (!a?.id) continue
        const id = String(a.id)
        const vals = row.stats ?? []
        const get = (name) => {
          const i = labels.indexOf(name)
          return i >= 0 ? vals[i] : undefined
        }

        // team aggregates feed the team defense of the OTHER side
        if (cat.name === 'passing') T.intsThrown += num(get('INT'))
        if (cat.name === 'fumbles') T.fumLost += num(get('LOST'))
        if (cat.name === 'defensive' && labels.includes('SACKS')) {
          T.hasSackCol = true
          T.sacks += dec(get('SACKS'))
        }

        // anyone in the kicking category is a kicker, even if ESPN leaves his position off the box score
        // position: from the box score if it has one, else from our player list; a passer with neither is a QB
        const pos = cat.name === 'kicking' ? 'K'
          : (normPos(a.position?.abbreviation) || normPos(positionById[id]) || (cat.name === 'passing' ? 'QB' : ''))
        if (!ALL_POSITIONS.has(pos)) {
          if (!pos && ['rushing', 'receiving'].includes(cat.name)) {
            // remember what he did, so the warning can tell a lineman's one-yard carry from a real skill player who is missing
            const u = T.unknown.get(id) ?? { name: a.displayName ?? id, touches: 0, yds: 0, td: 0 }
            u.touches += num(get(cat.name === 'rushing' ? 'CAR' : 'REC'))
            u.yds += num(get('YDS'))
            u.td += num(get('TD'))
            T.unknown.set(id, u)
          }
          continue
        }
        if (!players.has(id)) {
          players.set(id, { id, full_name: a.displayName ?? a.fullName ?? 'Unknown', position: pos, nfl_team: abbr })
        }
        if (['passing', 'rushing', 'receiving'].includes(cat.name)) {
          const sk = T.skill.get(id) ?? { name: a.displayName ?? a.fullName ?? '', cats: new Set() }
          sk.cats.add(cat.name)
          T.skill.set(id, sk)
        }
        const s = stats.get(id) ?? blank(id)
        switch (cat.name) {
          case 'passing': {
            // anyone who throws a pass is listed here, whatever his position (a receiver's incomplete trick pass counts too)
            const [cmp, att] = frac(get('C/ATT'))
            s.pass_cmp = cmp; s.pass_att = att
            s.pass_yds = num(get('YDS')); s.pass_td = num(get('TD')); s.pass_int = num(get('INT'))
            // ESPN's passing SACKS column reads "sacks-yards lost", e.g. "3-21"
            s.pass_sacked = num(String(get('SACKS') ?? '0').split('-')[0])
            break
          }
          case 'kickReturns':
            s.kr_yds = num(get('YDS'))
            break
          case 'puntReturns':
            s.pr_yds = num(get('YDS'))
            break
          case 'rushing':
            s.rush_att = num(get('CAR')); s.rush_yds = num(get('YDS')); s.rush_td = num(get('TD'))
            break
          case 'receiving':
            s.rec = num(get('REC')); s.rec_yds = num(get('YDS')); s.rec_td = num(get('TD'))
            break
          case 'fumbles':
            s.fum_lost = num(get('LOST'))
            if (IDP_POSITIONS.has(pos)) s.idp_fum_rec = num(get('REC'))   // a defender's fumble recovery
            break
          case 'defensive': {
            // tackles, sacks and the rest, for individual defensive players only (offensive players' tackles are not scored)
            if (!IDP_POSITIONS.has(pos)) continue
            const tot = num(get('TOT')), solo = num(get('SOLO'))
            s.idp_solo = solo
            s.idp_ast = Math.max(0, tot - solo)
            s.idp_sacks = dec(get('SACKS'))
            s.idp_tfl = dec(get('TFL'))
            s.idp_pd = num(get('PD'))
            s.idp_qb_hits = num(get('QB HTS') ?? get('QB HITS'))
            s.idp_td = Math.max(s.idp_td, num(get('TD')))   // max, so an interception-return TD listed in both places is not counted twice
            T.idpRows = (T.idpRows ?? 0) + 1
            break
          }
          case 'interceptions':
            if (!IDP_POSITIONS.has(pos)) continue
            s.idp_int = num(get('INT'))
            s.idp_int_yds = num(get('YDS'))
            s.idp_td = Math.max(s.idp_td, num(get('TD')))
            break
          case 'kicking': {
            const [fgm, fga] = frac(get('FG'))
            s.fg_made = fgm; s.fg_att = fga
            { const [xpm, xpa] = frac(get('XP')); s.xp_made = xpm; s.xp_att = xpa }
            T.kickers.push({ id, made: fgm })
            break
          }
          default:
            continue
        }
        stats.set(id, s)
      }
    }
  }

  // ---- scoring plays: who scored what, and by what kind of play
  const sideAbbr = { home: null, away: null }
  for (const T of Object.values(teams)) if (T.homeAway) sideAbbr[T.homeAway] = T.abbr
  for (const c of json?.header?.competitions?.[0]?.competitors ?? []) {
    if (c?.homeAway && c?.team?.abbreviation) sideAbbr[c.homeAway] ??= c.team.abbreviation
  }

  const events = []
  let prevH = 0
  let prevA = 0
  for (const p of json?.scoringPlays ?? []) {
    const h = num(p.homeScore)
    const a = num(p.awayScore)
    const dh = h - prevH
    const da = a - prevA
    prevH = h
    prevA = a
    const side = dh > 0 && da <= 0 ? 'home' : da > 0 && dh <= 0 ? 'away' : null
    let abbr = side ? sideAbbr[side] : null
    if (!abbr && p.team?.id) abbr = Object.values(teams).find((t) => t.id && t.id === String(p.team.id))?.abbr ?? null
    if (!abbr) { warnings.push('A scoring play could not be assigned to a team'); continue }
    const delta = side === 'home' ? dh : side === 'away' ? da : 0
    let kind = classifyPlay(p, delta)
    const prev = events[events.length - 1]
    if (kind === 'pat' && prev && prev.abbr === abbr && (prev.kind === 'def_td' || prev.kind === 'st_td')) kind = 'pat_nonoff'
    const text = `${p.type?.text ?? ''} ${p.text ?? ''} ${p.shortText ?? ''}`
    // a successful two-point conversion adds 2 points on its own, or 8 when it is folded into a touchdown play
    const two = TWO_PT.test(text) && (delta === 2 || delta === 8)
    events.push({ abbr, kind, delta, text, two, dist: kind === 'fg' ? Number(FG_DIST.exec(`${p.text ?? ''} ${p.shortText ?? ''}`)?.[1]) || null : null })
  }
  const lastScore = { home: prevH, away: prevA }

  // ---- two-point conversions (rushing or receiving): the scoring play names the player
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const lastName = (n) => n.replace(/\s+(jr|sr|ii|iii|iv|v)\.?$/i, '').trim().split(/\s+/).pop()
  for (const e of events) {
    if (!e.two) continue
    const T = teams[e.abbr]
    if (!T) continue
    // When the conversion is folded into a touchdown play, ESPN writes it as "... TD play (QB Pass to WR for Two-Point Conversion)":
    // the names come BEFORE the phrase "Two-Point Conversion", so use the whole parenthetical, not the text after the phrase
    // (and not the touchdown scorer, who is outside the parentheses).
    let seg = e.text
    if (e.delta === 8) {
      const paren = [...e.text.matchAll(/\(([^()]*)\)/g)].map((m) => m[1]).find((t) => TWO_PT.test(t))
      seg = paren ?? e.text.slice(Math.max(e.text.search(TWO_PT), 0))
    }
    const named = [...T.skill].filter(([, sk]) => sk.name && (
      new RegExp(`\\b${esc(sk.name)}\\b`, 'i').test(seg) || new RegExp(`\\b${esc(lastName(sk.name))}\\b`, 'i').test(seg)))
    const byPass = /\b(pass|reception|catch|caught|from)\b/i.test(seg)
    let pool = named.filter(([, sk]) => sk.cats.has(byPass ? 'receiving' : 'rushing'))
    if (pool.length === 0) pool = named.filter(([, sk]) => sk.cats.has('rushing') || sk.cats.has('receiving'))
    if (pool.length === 1 && stats.get(pool[0][0])) stats.get(pool[0][0]).two_pt += 1
    else warnings.push(`${e.abbr}: a two-point conversion could not be matched to one player (play: "${e.text.replace(/\s+/g, ' ').trim().slice(0, 140)}")`)
  }

  // Players ESPN gives no position for and who are not in our player list. Split into
  //   - "needs attention": real production (a touchdown or 10+ yards), so he is probably a fantasy player who is missing from the pool
  //   - "NOTE:" (no action needed): a minimal touch (a lineman's short carry, a defender's catch), which is not worth scoring
  // Warnings that start with "NOTE:" are shown separately in the app as information, not as problems.
  for (const T of Object.values(teams)) {
    const line = (u) => `${u.name} (${u.touches} touch${u.touches === 1 ? '' : 'es'}, ${u.yds} yds${u.td ? `, ${u.td} TD` : ''})`
    const all = [...T.unknown.values()]
    const real = all.filter((u) => u.td > 0 || u.yds >= 10)
    const minor = all.filter((u) => !(u.td > 0 || u.yds >= 10))
    if (real.length) {
      warnings.push(`${T.abbr}: ${real.length} player(s) have stats that were not counted because they are not in the player list: ${real.map(line).join(', ')}. If you have already run "Load all NFL players", they are probably not on a current NFL roster, so their points for this week are not counted.`)
    }
    if (minor.length) {
      warnings.push(`NOTE: ${T.abbr}: skipped ${minor.map(line).join(', ')}. Minimal stats, most likely a lineman or defender, so nothing to fix.`)
    }
  }

  // IDP: defensive stats are only saved for defenders who are in the player list
  if (Object.values(teams).some((T) => T.cats.has('defensive')) && !Object.values(teams).some((T) => T.idpRows)) {
    warnings.push('NOTE: Defensive player stats were not saved because no defenders are in the player list yet. This only matters if you use IDP. Run Load all NFL players, then pull this week again.')
  }

  // ---- kicker distances: each team's FGs go to that team's kicker
  for (const T of Object.values(teams)) {
    const fgs = events.filter((e) => e.abbr === T.abbr && e.kind === 'fg')
    if (fgs.length === 0) continue
    const kicker = [...T.kickers].sort((x, y) => y.made - x.made)[0]
    let s = kicker ? stats.get(kicker.id) : null
    if (!s && knownKickers[T.abbr]) {
      // ESPN left the kicker out of the box score: build his line from the scoring plays (misses can't be known)
      const id = knownKickers[T.abbr]
      // an extra point shows up either as its own 1-point play or folded into a 7-point touchdown play
      const pats = events.filter((e) => e.abbr === T.abbr && ((e.kind === 'pat' || e.kind === 'pat_nonoff') && !e.two ||
        (['off', 'def_td', 'st_td'].includes(e.kind) && e.delta === 7))).length
      s = blank(id)
      s.fg_made = fgs.length; s.fg_att = fgs.length
      s.xp_made = pats; s.xp_att = pats
      stats.set(id, s)
      warnings.push(`${T.abbr}: the kicker was missing from ESPN's box score, so his line was built from the scoring plays (field goals and extra points made; misses can't be known)`)
    }
    if (!s) {
      warnings.push(`${T.abbr}: field goals found but no kicker in the box score or on the ${T.abbr} roster (stat groups ESPN sent: ${[...T.cats].join(', ') || 'none'})`)
      continue
    }
    if (fgs.some((f) => !f.dist)) warnings.push(`${T.abbr}: a field goal had no readable distance`)
    if (fgs.length !== s.fg_made) warnings.push(`${T.abbr}: ${fgs.length} field goals in scoring plays vs ${s.fg_made} in the kicking stats`)
    for (const f of fgs) {
      if (!f.dist) continue
      s.fg_yds += f.dist
      if (f.dist >= 50) s.fg_50_plus += 1
      else if (f.dist >= 40) s.fg_40_49 += 1
    }
  }

  // ---- blocked kicks: credited to the team NOT on offense for that drive
  const blocked = {}
  const drives = [...(json?.drives?.previous ?? []), ...(json?.drives?.current ? [json.drives.current] : [])]
  for (const d of drives) {
    const off = d?.team?.abbreviation
    if (!off) continue
    for (const pl of d?.plays ?? []) {
      if (/\bblock/.test(String(pl?.type?.text ?? '').toLowerCase())) {
        const def = Object.keys(teams).find((x) => x !== off)
        if (def) blocked[def] = (blocked[def] ?? 0) + 1
      }
    }
  }

  // ---- team defense rows
  const abbrs = Object.keys(teams)
  if (abbrs.length === 2) {
    const finalScore = {}
    for (const c of json?.header?.competitions?.[0]?.competitors ?? []) {
      if (c?.team?.abbreviation && c.score !== undefined) finalScore[c.team.abbreviation] = num(c.score)
    }
    if (sideAbbr.home && finalScore[sideAbbr.home] === undefined) finalScore[sideAbbr.home] = lastScore.home
    if (sideAbbr.away && finalScore[sideAbbr.away] === undefined) finalScore[sideAbbr.away] = lastScore.away

    for (const abbr of abbrs) {
      const me = teams[abbr]
      const opp = teams[abbrs.find((x) => x !== abbr)]
      const mine = events.filter((e) => e.abbr === abbr)
      const theirs = events.filter((e) => e.abbr === opp.abbr)
      const d = blank(defId(abbr))

      d.def_sacks = me.hasSackCol ? me.sacks : num(String(opp.ts.sacksYardsLost ?? '').split('-')[0])
      if (!me.hasSackCol) warnings.push(`${abbr}: no sack column in defensive stats, used opponent sacks taken`)
      d.def_int = opp.intsThrown
      d.def_fum_rec = opp.fumLost
      d.def_safeties = mine.filter((e) => e.kind === 'safety').length
      d.def_tds = mine.filter((e) => e.kind === 'def_td').length
      d.st_tds = mine.filter((e) => e.kind === 'st_td').length
      d.def_blocked_kicks = blocked[abbr] ?? 0
      d.def_yds_allowed = opp.ts.totalYards !== undefined ? num(opp.ts.totalYards) : null

      // points allowed = opponent's OFFENSIVE points (not their defensive/special-teams scores or safeties)
      const offPts = theirs.filter((e) => ['off', 'fg', 'pat'].includes(e.kind)).reduce((t, e) => t + e.delta, 0)
      const allPts = theirs.reduce((t, e) => t + e.delta, 0)
      const oppFinal = finalScore[opp.abbr]
      const consistent = oppFinal === undefined ? events.length > 0 : allPts === oppFinal
      if (consistent) {
        d.def_pts_allowed = offPts
      } else if (oppFinal !== undefined) {
        const nonOff = theirs.filter((e) => e.kind === 'def_td' || e.kind === 'st_td').length * 6 +
          theirs.filter((e) => e.kind === 'safety').length * 2
        d.def_pts_allowed = Math.max(0, oppFinal - nonOff)
        warnings.push(`${abbr}: scoring plays didn't add up to the final score, estimated points allowed`)
      } else {
        warnings.push(`${abbr}: could not work out points allowed`)
      }

      players.set(defId(abbr), { id: defId(abbr), full_name: defName(me.name), position: 'DEF', nfl_team: abbr })
      stats.set(defId(abbr), d)
    }
  } else {
    warnings.push('Team defense skipped: the box score did not list exactly two teams')
  }

  return { players: [...players.values()], stats: [...stats.values()], warnings }
}
