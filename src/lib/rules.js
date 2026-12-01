// Mirrors the SQL in 01_schema.sql / 03_rules_and_commissioner.sql so the UI can preview
// scoring and explain keeper rules. The database is always the source of truth.

export const DEFAULT_SCORING = {
  pass_yd: 0.04, pass_td: 4, pass_int: -2,
  rush_yd: 0.1, rush_td: 6,
  rec: 1, rec_yd: 0.1, rec_td: 6,
  fum_lost: -2,
  fg: 3, fg_miss: -1, xp: 1,
  bonus_pass_300: 0, bonus_rush_100: 0, bonus_rec_100: 0,
}

export const SCORING_GROUPS = [
  { title: 'Passing', fields: [
    { key: 'pass_yd', label: 'Passing yard', perYard: true },
    { key: 'pass_td', label: 'Passing touchdown' },
    { key: 'pass_int', label: 'Interception thrown' },
  ] },
  { title: 'Rushing', fields: [
    { key: 'rush_yd', label: 'Rushing yard', perYard: true },
    { key: 'rush_td', label: 'Rushing touchdown' },
  ] },
  { title: 'Receiving', fields: [
    { key: 'rec', label: 'Reception' },
    { key: 'rec_yd', label: 'Receiving yard', perYard: true },
    { key: 'rec_td', label: 'Receiving touchdown' },
  ] },
  { title: 'Kicking', fields: [
    { key: 'fg', label: 'Field goal made' },
    { key: 'fg_miss', label: 'Field goal missed' },
    { key: 'xp', label: 'Extra point made' },
  ] },
  { title: 'Fumbles', fields: [
    { key: 'fum_lost', label: 'Fumble lost' },
  ] },
  { title: 'Bonuses', fields: [
    { key: 'bonus_pass_300', label: '300+ passing yards in a game' },
    { key: 'bonus_rush_100', label: '100+ rushing yards in a game' },
    { key: 'bonus_rec_100', label: '100+ receiving yards in a game' },
  ] },
]

export const SAMPLE_GAMES = [
  { name: 'QB: 312 yds, 3 TD, 1 INT, 18 rush yds',
    s: { pass_yds: 312, pass_td: 3, pass_int: 1, rush_yds: 18 } },
  { name: 'RB: 104 rush yds, 1 TD, 4 rec for 30 yds',
    s: { rush_yds: 104, rush_td: 1, rec: 4, rec_yds: 30 } },
  { name: 'WR: 8 rec, 121 yds, 2 TD',
    s: { rec: 8, rec_yds: 121, rec_td: 2 } },
  { name: 'K: 2 of 3 FG, 3 XP',
    s: { fg_made: 2, fg_att: 3, xp_made: 3 } },
]

const n = (v) => Number(v) || 0

export function calcPoints(s, sc) {
  const g = (k) => (sc[k] === undefined || sc[k] === '' ? DEFAULT_SCORING[k] : Number(sc[k]))
  const x = (k) => n(s[k])
  let p =
    x('pass_yds') * g('pass_yd') + x('pass_td') * g('pass_td') + x('pass_int') * g('pass_int') +
    x('rush_yds') * g('rush_yd') + x('rush_td') * g('rush_td') +
    x('rec') * g('rec') + x('rec_yds') * g('rec_yd') + x('rec_td') * g('rec_td') +
    x('fum_lost') * g('fum_lost') +
    x('fg_made') * g('fg') + (x('fg_att') - x('fg_made')) * g('fg_miss') + x('xp_made') * g('xp')
  if (x('pass_yds') >= 300) p += g('bonus_pass_300')
  if (x('rush_yds') >= 100) p += g('bonus_rush_100')
  if (x('rec_yds') >= 100) p += g('bonus_rec_100')
  return Math.round(p * 100) / 100
}

export const ordinal = (k) => {
  const v = k % 100
  if (v >= 11 && v <= 13) return `${k}th`
  return `${k}${['th', 'st', 'nd', 'rd'][k % 10] || 'th'}`
}

const plural = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`

/** Cost round for the Nth keep (timesKeptSoFar = how many times already kept). null = never drafted. */
export function keeperCost(draftRound, timesKeptSoFar, L) {
  if (draftRound == null) return L.undrafted_keeper_round
  return draftRound - L.keeper_round_escalation * (timesKeptSoFar + 1)
}

/** Plain-language summary of the keeper rules, built from the league's settings. */
export function rulesSummary(L) {
  if (!L.keepers_enabled) return ['Keepers are turned off in this league.']
  const out = []
  out.push(`Each team may keep up to ${plural(L.max_keepers, 'player')}.`)
  if (L.min_keeper_draft_round > 1) {
    out.push(`Only players drafted in round ${L.min_keeper_draft_round} or later can be kept.`)
  }
  const years = L.max_keeper_years
  out.push(years == null
    ? 'There is no limit on how many times a player can be kept.'
    : `A player can be kept at most ${plural(years, 'time')}, not counting the year he was drafted.`)
  const keeps = Math.min(years ?? 3, 3)
  if (L.keeper_round_escalation > 0) {
    const parts = []
    for (let k = 1; k <= keeps; k++) {
      parts.push(`the ${ordinal(k)} keep is ${plural(L.keeper_round_escalation * k, 'round')} earlier than the round drafted`)
    }
    out.push(`Keeper cost: ${parts.join('; ')}.`)
  } else {
    out.push('A kept player costs the round he was drafted in.')
  }
  out.push(`Free agent pickups cost a round ${L.undrafted_keeper_round} pick.`)
  if (!L.allow_same_round_keepers) out.push('Two of your keepers cannot cost the same round.')
  return out
}

/** Rows for the "drafted in round -> cost of 1st / 2nd keep" table. */
export function costTable(L) {
  const keeps = Math.min(L.max_keeper_years ?? 3, 3)
  const rows = []
  for (let r = Math.max(L.min_keeper_draft_round, 1); r <= L.draft_rounds; r++) {
    const costs = []
    for (let k = 1; k <= keeps; k++) {
      const c = r - L.keeper_round_escalation * k
      costs.push(c >= 1 ? c : null)
    }
    rows.push({ round: r, costs })
  }
  return { keeps, rows }
}

export const SLOT_KEYS = ['QB', 'RB', 'WR', 'TE', 'FLEX', 'K', 'BN', 'IR']
export const SLOT_LABELS = {
  QB: 'Quarterback', RB: 'Running back', WR: 'Wide receiver', TE: 'Tight end',
  FLEX: 'Flex (RB / WR / TE)', K: 'Kicker', BN: 'Bench', IR: 'Injured reserve',
}

export const toNum = (s, fallback = null) => {
  if (s === '' || s === null || s === undefined) return fallback
  const v = Number(s)
  return Number.isFinite(v) ? v : fallback
}

export const toLocalInput = (iso) => {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (v) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export const fmtTime = (iso) =>
  new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
