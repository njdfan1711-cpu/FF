// Matching logic for the roster CSV import: reads the columns, matches player names to our player list, matches team names
// to the league's teams. Pure functions (no screen code) so they can be tested on their own.
import { parseCsv } from './csv'

const stripAccents = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')

/** "Amon-Ra St. Brown Jr." -> "amon ra st brown"  (same treatment on both sides, so punctuation and suffixes never matter) */
export function normName(s) {
  return stripAccents(s).toLowerCase().replace(/[.'’`]/g, '').replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, ' ').replace(/\s+/g, ' ').trim()
}
const key = (s) => stripAccents(s).toLowerCase().replace(/[^a-z0-9]/g, '')

const ALIASES = {
  team: ['team', 'teamname', 'fantasyteam', 'gmteam', 'squad'],
  player: ['player', 'playername', 'name', 'athlete', 'roster'],
  position: ['pos', 'position'],
  nfl_team: ['nflteam', 'proteam', 'nfl', 'club', 'nflclub', 'teamabbr', 'abbr'],
  draft_round: ['draftround', 'round', 'rd', 'draftedround'],
  years_kept: ['yearskept', 'keeps', 'timeskept', 'keepercount', 'keeperyears'],
}

/** Which column holds what, from the header row. Returns { cols, missing } where cols maps field -> column index. */
export function detectColumns(header) {
  const cols = {}
  header.forEach((h, i) => {
    const k = key(h)
    for (const [field, names] of Object.entries(ALIASES)) if (cols[field] === undefined && names.includes(k)) cols[field] = i
  })
  return cols
}

const TEAM_FIX = { WAS: 'WSH', JAC: 'JAX', LA: 'LAR', ARZ: 'ARI', GNB: 'GB', KAN: 'KC', NOR: 'NO', NWE: 'NE', SFO: 'SF', TAM: 'TB', SD: 'LAC', STL: 'LAR', OAK: 'LV' }
export const normNflTeam = (t) => { const u = String(t ?? '').trim().toUpperCase(); return TEAM_FIX[u] ?? u }
export const normPosition = (p) => {
  const u = String(p ?? '').trim().toUpperCase().replace(/[^A-Z/]/g, '')
  if (['DST', 'D/ST', 'D', 'DEFENSE'].includes(u)) return 'DEF'
  if (u === 'PK') return 'K'
  if (['DE', 'DT', 'NT', 'DL'].includes(u)) return 'DL'
  if (['OLB', 'ILB', 'MLB', 'LB'].includes(u)) return 'LB'
  if (['CB', 'S', 'FS', 'SS', 'DB'].includes(u)) return 'DB'
  return ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'].includes(u) ? u : ''
}

/** Yahoo-style cells: "Patrick Mahomes KC - QB", "Patrick Mahomes (KC - QB)", "Patrick Mahomes, KC, QB" -> name + team + position. */
export function parsePlayerCell(text) {
  const t = String(text ?? '').trim()
  let m = /^(.*?)[\s,(\-–]+([A-Za-z]{2,3})\s*[-–,/]\s*(QB|RB|WR|TE|K|PK|DEF|DST|D\/ST)\)?\s*$/i.exec(t)
  if (m) return { name: m[1].trim(), nfl_team: normNflTeam(m[2]), position: normPosition(m[3]) }
  m = /^(.*?)\s*[(,]\s*(QB|RB|WR|TE|K|PK|DEF|DST|D\/ST)\)?\s*$/i.exec(t)
  if (m) return { name: m[1].trim(), nfl_team: '', position: normPosition(m[2]) }
  return { name: t, nfl_team: '', position: '' }
}

/** Reads the CSV into { teams: [{ name, players: [row] }], hasPlayers, problems }. Each row keeps its line number for messages. */
export function readRosterCsv(text) {
  const rows = parseCsv(text)
  const problems = []
  if (rows.length < 2) return { teams: [], hasPlayers: false, problems: ['The file needs a header row and at least one data row.'] }
  const cols = detectColumns(rows[0])
  if (cols.team === undefined) problems.push('No team column found. The first row must have a column named "team".')
  const hasPlayers = cols.player !== undefined
  if (problems.length) return { teams: [], hasPlayers, problems }

  const byTeam = new Map()
  rows.slice(1).forEach((r, i) => {
    const teamName = (r[cols.team] ?? '').trim()
    if (!teamName) return
    const t = byTeam.get(teamName) ?? { name: teamName, players: [] }
    byTeam.set(teamName, t)
    if (!hasPlayers) return
    const raw = (r[cols.player] ?? '').trim()
    if (!raw) return
    const cell = parsePlayerCell(raw)
    const num = (idx) => (idx === undefined ? null : (Number.isFinite(Number(r[idx])) && String(r[idx]).trim() !== '' ? Number(r[idx]) : null))
    t.players.push({
      line: i + 2, raw, name: cell.name,
      position: normPosition(cols.position !== undefined ? r[cols.position] : '') || cell.position,
      nfl_team: normNflTeam(cols.nfl_team !== undefined ? r[cols.nfl_team] : '') || cell.nfl_team,
      draft_round: num(cols.draft_round), years_kept: num(cols.years_kept),
    })
  })
  return { teams: [...byTeam.values()], hasPlayers, problems }
}

// ---------- matching players ----------
const DEF_WORDS = /\b(d st|dst|defense|defence|def|team)\b/g
const defKey = (s) => normName(s).replace(DEF_WORDS, ' ').replace(/\s+/g, ' ').trim()

export function buildPlayerIndex(players) {
  const byName = new Map()
  const defs = []
  for (const p of players) {
    const k = normName(p.full_name)
    if (!byName.has(k)) byName.set(k, [])
    byName.get(k).push(p)
    if (p.position === 'DEF') defs.push({ p, k: defKey(p.full_name) })
  }
  return { byName, defs, all: players }
}

function lev(a, b, cap = 3) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j]
  }
  return prev[b.length]
}

/** { status: 'matched' | 'ambiguous' | 'unmatched', player?, options } for one CSV row. */
export function matchPlayer(row, index) {
  const pos = row.position
  const team = row.nfl_team
  const isDef = pos === 'DEF' || /\b(d\/?st|defense|defence)\b/i.test(row.raw)
  if (isDef) {
    const want = defKey(row.name)
    const found = index.defs.filter(({ p, k }) =>
      (team && p.nfl_team === team && want === '') || k === want || (want.length >= 3 && (k.includes(want) || k.split(' ').pop() === want)) ||
      p.nfl_team?.toLowerCase() === want || (team && p.nfl_team === team && want === normName(team))).map((x) => x.p)
    const uniq = [...new Map(found.map((p) => [p.id, p])).values()]
    if (uniq.length === 1) return { status: 'matched', player: uniq[0], options: [] }
    if (uniq.length > 1) return { status: 'ambiguous', options: uniq }
  }
  let cands = index.byName.get(normName(row.name)) ?? []
  if (cands.length > 1 && pos) { const f = cands.filter((p) => p.position === pos); if (f.length) cands = f }
  if (cands.length > 1 && team) { const f = cands.filter((p) => p.nfl_team === team); if (f.length) cands = f }
  if (cands.length === 1) return { status: 'matched', player: cands[0], options: [] }
  if (cands.length > 1) return { status: 'ambiguous', options: cands }

  // no exact name: suggest the closest names (same last name + first initial, or a few letters off)
  const n = normName(row.name)
  const parts = n.split(' ')
  const last = parts[parts.length - 1], initial = parts[0]?.[0]
  const scored = []
  for (const p of index.all) {
    const pn = normName(p.full_name)
    const pp = pn.split(' ')
    let score = null
    if (pp[pp.length - 1] === last && pp[0]?.[0] === initial) score = 1
    else { const d = lev(n, pn); if (d <= 3) score = 1 + d }
    if (score !== null && (!pos || p.position === pos)) scored.push([score, p])
  }
  scored.sort((a, b) => a[0] - b[0])
  return { status: 'unmatched', options: scored.slice(0, 5).map((x) => x[1]) }
}

// ---------- matching teams ----------
const tkey = (s) => normName(s).replace(/ /g, '')
/** CSV team name -> existing team id ('' when nothing matches), by exact name, then by contained name, then by the GM's name. */
export function autoMapTeams(csvNames, teams) {
  const out = {}
  for (const name of csvNames) {
    const k = tkey(name)
    let hit = teams.find((t) => tkey(t.name) === k)
    if (!hit && k.length >= 4) hit = teams.find((t) => { const tk = tkey(t.name); return tk.length >= 4 && (tk.includes(k) || k.includes(tk)) })
    if (!hit) hit = teams.find((t) => t.owner?.display_name && tkey(t.owner.display_name) === k)
    out[name] = hit?.id ?? ''
  }
  return out
}

export const SAMPLE_CSV = [
  ['team', 'player', 'position', 'nfl_team', 'draft_round', 'years_kept'],
  ['Team One', 'Patrick Mahomes', 'QB', 'KC', '1', '0'],
  ['Team One', 'Travis Kelce', 'TE', 'KC', '4', '1'],
  ['Team One', 'Kansas City Chiefs D/ST', 'DEF', 'KC', '', ''],
  ['Team Two', 'Josh Allen', 'QB', 'BUF', '2', '0'],
  ['Team Two', 'Amon-Ra St. Brown', 'WR', 'DET', '3', '0'],
]
