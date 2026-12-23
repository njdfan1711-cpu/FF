// Mirrors the SQL in 01_schema.sql / 03_rules_and_commissioner.sql so the UI can preview
// scoring and explain keeper rules. The database is always the source of truth.

export const DEFAULT_PA_TIERS = [
  { max: 0, pts: 10 }, { max: 6, pts: 7 }, { max: 13, pts: 4 }, { max: 20, pts: 1 },
  { max: 27, pts: 0 }, { max: 34, pts: -1 }, { max: 9999, pts: -4 },
]

export const DEFAULT_SCORING = {
  pass_yd: 0.04, pass_td: 4, pass_int: -2, pass_sack: 0, pass_cmp: 0, pass_inc: 0,
  rush_att: 0, rush_yd: 0.1, rush_td: 6,
  rec: 1, rec_yd: 0.1, rec_td: 6,
  fum_lost: -2, kr_yd: 0, pr_yd: 0,
  fg: 3, fg_yd: 0, fg_bonus_40: 0, fg_bonus_50: 0, fg_miss: -1, xp: 1, xp_miss: 0, two_pt: 0,
  bonus_pass_300: 0, bonus_rush_100: 0, bonus_rec_100: 0,
  def_sack: 1, def_int: 2, def_fum_rec: 2, def_safety: 2, def_td: 6, st_td: 6, def_blocked_kick: 2,
  idp_solo: 0, idp_ast: 0, idp_tfl: 0, idp_sack: 0, idp_qb_hit: 0, idp_pd: 0, idp_int: 0, idp_int_yd: 0, idp_fum_rec: 0, idp_td: 0,
  def_pa_tiers: DEFAULT_PA_TIERS,
  def_ya_tiers: [],
}

/** Suggested values for leagues that turn on IDP (individual defensive players). The commissioner can change every one. */
export const IDP_STARTER_VALUES = {
  idp_solo: 1, idp_ast: 0.5, idp_tfl: 1, idp_sack: 3, idp_qb_hit: 0.5, idp_pd: 1, idp_int: 3, idp_int_yd: 0, idp_fum_rec: 2, idp_td: 6,
}

/** The plain-number settings (everything except the tier tables). */
export const SCORING_NUMERIC_KEYS = Object.keys(DEFAULT_SCORING).filter((k) => !Array.isArray(DEFAULT_SCORING[k]))

export const SCORING_GROUPS = [
  { title: 'Passing', fields: [
    { key: 'pass_yd', label: 'Passing yard', perYard: true },
    { key: 'pass_td', label: 'Passing touchdown' },
    { key: 'pass_int', label: 'Interception thrown' },
    { key: 'pass_sack', label: 'Sacked (QB)' },
    { key: 'pass_cmp', label: 'Completion' },
    { key: 'pass_inc', label: 'Incomplete pass (any player who throws one)' },
  ] },
  { title: 'Returns', fields: [
    { key: 'kr_yd', label: 'Kickoff return yard', perYard: true },
    { key: 'pr_yd', label: 'Punt return yard', perYard: true },
  ] },
  { title: 'Rushing', fields: [
    { key: 'rush_att', label: 'Rushing attempt (carry)' },
    { key: 'rush_yd', label: 'Rushing yard', perYard: true },
    { key: 'rush_td', label: 'Rushing touchdown' },
  ] },
  { title: 'Receiving', fields: [
    { key: 'rec', label: 'Reception' },
    { key: 'rec_yd', label: 'Receiving yard', perYard: true },
    { key: 'rec_td', label: 'Receiving touchdown' },
  ] },
  { title: 'Two-point conversions', fields: [
    { key: 'two_pt', label: 'Two-point conversion made (rushing or receiving)' },
  ] },
  { title: 'Kicking', fields: [
    { key: 'fg', label: 'Field goal made (flat)' },
    { key: 'fg_yd', label: 'Field goal, per yard of distance', fgYard: true },
    { key: 'fg_bonus_40', label: 'Field goal of 40 to 49 yards, bonus' },
    { key: 'fg_bonus_50', label: 'Field goal of 50+ yards, bonus' },
    { key: 'fg_miss', label: 'Field goal missed' },
    { key: 'xp', label: 'Extra point made' },
    { key: 'xp_miss', label: 'Extra point missed' },
  ] },
  { title: 'Team defense', fields: [
    { key: 'def_sack', label: 'Sack' },
    { key: 'def_int', label: 'Interception' },
    { key: 'def_fum_rec', label: 'Fumble recovery' },
    { key: 'def_safety', label: 'Safety' },
    { key: 'def_td', label: 'Defensive touchdown' },
    { key: 'st_td', label: 'Special teams touchdown' },
    { key: 'def_blocked_kick', label: 'Blocked kick' },
  ] },
  { title: 'Individual defensive players (IDP)', idp: true, fields: [
    { key: 'idp_solo', label: 'Solo tackle' },
    { key: 'idp_ast', label: 'Assisted tackle' },
    { key: 'idp_tfl', label: 'Tackle for loss' },
    { key: 'idp_sack', label: 'Sack' },
    { key: 'idp_qb_hit', label: 'QB hit' },
    { key: 'idp_pd', label: 'Pass defensed' },
    { key: 'idp_int', label: 'Interception' },
    { key: 'idp_int_yd', label: 'Interception return, per yard', perYard: true },
    { key: 'idp_fum_rec', label: 'Fumble recovery' },
    { key: 'idp_td', label: 'Defensive touchdown' },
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
  { name: 'LB: 6 solo, 2 assisted, 1 tackle for loss, 1 sack, 1 pass defensed', idp: true,
    s: { idp_solo: 6, idp_ast: 2, idp_tfl: 1, idp_sacks: 1, idp_pd: 1 } },
  { name: 'QB: 312 yds, 3 TD, 1 INT, 3 sacked, 18 rush yds',
    s: { pass_yds: 312, pass_td: 3, pass_int: 1, pass_sacked: 3, rush_yds: 18 } },
  { name: 'RB: 22 carries, 104 rush yds, 1 TD, 4 rec for 30 yds',
    s: { rush_att: 22, rush_yds: 104, rush_td: 1, rec: 4, rec_yds: 30 } },
  { name: 'WR: 8 rec, 121 yds, 2 TD',
    s: { rec: 8, rec_yds: 121, rec_td: 2 } },
  { name: 'K: one 47-yard field goal',
    s: { fg_made: 1, fg_att: 1, fg_yds: 47 } },
  { name: 'K: 3 of 4 FG (47, 32, 52 yds), 2 XP',
    s: { fg_made: 3, fg_att: 4, fg_yds: 131, fg_40_49: 1, fg_50_plus: 1, xp_made: 2 } },
  { name: 'QB: 24 of 38 passing',
    s: { pass_cmp: 24, pass_att: 38 } },
  { name: 'RB: 75 kickoff return yards',
    s: { kr_yds: 75 } },
  { name: 'RB: 1 two-point conversion',
    s: { two_pt: 1 } },
  { name: 'K: 2 of 3 extra points',
    s: { xp_made: 2, xp_att: 3 } },
  { name: 'D/ST: 3 sacks, 1 INT, 1 fumble rec, 13 pts and 301 yds allowed',
    s: { def_sacks: 3, def_int: 1, def_fum_rec: 1, def_pts_allowed: 13, def_yds_allowed: 301 } },
  { name: 'D/ST: shutout, 2.5 sacks, 1 defensive TD',
    s: { def_sacks: 2.5, def_tds: 1, def_pts_allowed: 0, def_yds_allowed: 180 } },
]

/** First tier whose "max" is at least the value (tiers are matched in ascending "max" order). */
export function tierPoints(value, tiers) {
  const sorted = [...(tiers ?? [])].sort((a, b) => Number(a.max) - Number(b.max))
  const hit = sorted.find((t) => value <= Number(t.max))
  return hit ? Number(hit.pts) || 0 : 0
}

const n = (v) => Number(v) || 0

export function calcPoints(s, sc) {
  const g = (k) => (sc[k] === undefined || sc[k] === '' || sc[k] === null ? DEFAULT_SCORING[k] : Number(sc[k]))
  const x = (k) => n(s[k])
  let p =
    x('pass_yds') * g('pass_yd') + x('pass_td') * g('pass_td') + x('pass_int') * g('pass_int') + x('pass_sacked') * g('pass_sack') +
    x('pass_cmp') * g('pass_cmp') + Math.max(x('pass_att') - x('pass_cmp'), 0) * g('pass_inc') +
    x('kr_yds') * g('kr_yd') + x('pr_yds') * g('pr_yd') +
    x('rush_att') * g('rush_att') + x('rush_yds') * g('rush_yd') + x('rush_td') * g('rush_td') +
    x('rec') * g('rec') + x('rec_yds') * g('rec_yd') + x('rec_td') * g('rec_td') +
    x('fum_lost') * g('fum_lost') + x('two_pt') * g('two_pt') +
    x('fg_made') * g('fg') + x('fg_yds') * g('fg_yd') +
    x('fg_40_49') * g('fg_bonus_40') + x('fg_50_plus') * g('fg_bonus_50') +
    (x('fg_att') - x('fg_made')) * g('fg_miss') + x('xp_made') * g('xp') + Math.max(x('xp_att') - x('xp_made'), 0) * g('xp_miss') +
    x('def_sacks') * g('def_sack') + x('def_int') * g('def_int') + x('def_fum_rec') * g('def_fum_rec') +
    x('def_safeties') * g('def_safety') + x('def_tds') * g('def_td') + x('st_tds') * g('st_td') +
    x('def_blocked_kicks') * g('def_blocked_kick') +
    x('idp_solo') * g('idp_solo') + x('idp_ast') * g('idp_ast') + x('idp_tfl') * g('idp_tfl') + x('idp_sacks') * g('idp_sack') +
    x('idp_qb_hits') * g('idp_qb_hit') + x('idp_pd') * g('idp_pd') + x('idp_int') * g('idp_int') + x('idp_int_yds') * g('idp_int_yd') +
    x('idp_fum_rec') * g('idp_fum_rec') + x('idp_td') * g('idp_td')
  if (x('pass_yds') >= 300) p += g('bonus_pass_300')
  if (x('rush_yds') >= 100) p += g('bonus_rush_100')
  if (x('rec_yds') >= 100) p += g('bonus_rec_100')
  if (s.def_pts_allowed !== undefined && s.def_pts_allowed !== null) {
    p += tierPoints(s.def_pts_allowed, sc.def_pa_tiers ?? DEFAULT_PA_TIERS)
  }
  if (s.def_yds_allowed !== undefined && s.def_yds_allowed !== null) {
    p += tierPoints(s.def_yds_allowed, sc.def_ya_tiers ?? [])
  }
  return Math.round(p * 100) / 100
}

/**
 * The scoring log for one game: one line per stat that earned or cost points, e.g.
 * { label: 'Receiving yards', count: 70, rate: 0.1, pts: 7 }. Mirrors calcPoints (and the database function) exactly;
 * lines with no stat or a rate of 0 are left out.
 */
export function scoreLines(s, sc) {
  const g = (k) => (sc[k] === undefined || sc[k] === '' || sc[k] === null ? DEFAULT_SCORING[k] : Number(sc[k]))
  const x = (k) => n(s[k])
  const lines = []
  const add = (label, count, rate, note) => {
    if (!count || !rate) return
    lines.push({ label, count, rate, pts: Math.round(count * rate * 100) / 100, note })
  }
  add('Passing yards', x('pass_yds'), g('pass_yd'))
  add('Passing touchdowns', x('pass_td'), g('pass_td'))
  add('Interceptions thrown', x('pass_int'), g('pass_int'))
  add('Times sacked', x('pass_sacked'), g('pass_sack'))
  add('Pass completions', x('pass_cmp'), g('pass_cmp'))
  add('Incomplete passes', Math.max(x('pass_att') - x('pass_cmp'), 0), g('pass_inc'))
  add('Kickoff return yards', x('kr_yds'), g('kr_yd'))
  add('Punt return yards', x('pr_yds'), g('pr_yd'))
  add('Rushing attempts', x('rush_att'), g('rush_att'))
  add('Rushing yards', x('rush_yds'), g('rush_yd'))
  add('Rushing touchdowns', x('rush_td'), g('rush_td'))
  add('Receptions', x('rec'), g('rec'))
  add('Receiving yards', x('rec_yds'), g('rec_yd'))
  add('Receiving touchdowns', x('rec_td'), g('rec_td'))
  add('Two-point conversions', x('two_pt'), g('two_pt'))
  add('Fumbles lost', x('fum_lost'), g('fum_lost'))
  add('Field goals made', x('fg_made'), g('fg'))
  add('Field goal yards', x('fg_yds'), g('fg_yd'))
  add('Field goals 40 to 49 yards (bonus)', x('fg_40_49'), g('fg_bonus_40'))
  add('Field goals 50+ yards (bonus)', x('fg_50_plus'), g('fg_bonus_50'))
  add('Field goals missed', x('fg_att') - x('fg_made'), g('fg_miss'))
  add('Extra points made', x('xp_made'), g('xp'))
  add('Extra points missed', Math.max(x('xp_att') - x('xp_made'), 0), g('xp_miss'))
  if (x('pass_yds') >= 300) add('300+ passing yards bonus', 1, g('bonus_pass_300'))
  if (x('rush_yds') >= 100) add('100+ rushing yards bonus', 1, g('bonus_rush_100'))
  if (x('rec_yds') >= 100) add('100+ receiving yards bonus', 1, g('bonus_rec_100'))
  add('Sacks', x('def_sacks'), g('def_sack'))
  add('Interceptions', x('def_int'), g('def_int'))
  add('Fumble recoveries', x('def_fum_rec'), g('def_fum_rec'))
  add('Safeties', x('def_safeties'), g('def_safety'))
  add('Defensive touchdowns', x('def_tds'), g('def_td'))
  add('Special teams touchdowns', x('st_tds'), g('st_td'))
  add('Blocked kicks', x('def_blocked_kicks'), g('def_blocked_kick'))
  add('Solo tackles', x('idp_solo'), g('idp_solo'))
  add('Assisted tackles', x('idp_ast'), g('idp_ast'))
  add('Tackles for loss', x('idp_tfl'), g('idp_tfl'))
  add('Sacks', x('idp_sacks'), g('idp_sack'))
  add('QB hits', x('idp_qb_hits'), g('idp_qb_hit'))
  add('Passes defensed', x('idp_pd'), g('idp_pd'))
  add('Interceptions', x('idp_int'), g('idp_int'))
  add('Interception return yards', x('idp_int_yds'), g('idp_int_yd'))
  add('Fumble recoveries', x('idp_fum_rec'), g('idp_fum_rec'))
  add('Defensive touchdowns', x('idp_td'), g('idp_td'))
  if (s.def_pts_allowed !== undefined && s.def_pts_allowed !== null) {
    const pts = tierPoints(s.def_pts_allowed, sc.def_pa_tiers ?? DEFAULT_PA_TIERS)
    if (pts) lines.push({ label: `${s.def_pts_allowed} points allowed`, count: null, rate: null, pts })
  }
  if (s.def_yds_allowed !== undefined && s.def_yds_allowed !== null) {
    const pts = tierPoints(s.def_yds_allowed, sc.def_ya_tiers ?? [])
    if (pts) lines.push({ label: `${s.def_yds_allowed} yards allowed`, count: null, rate: null, pts })
  }
  return lines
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

export const SLOT_KEYS = ['QB', 'RB', 'WR', 'TE', 'FLEX', 'K', 'DEF', 'DL', 'LB', 'DB', 'DFLEX', 'BN', 'IR']
export const IDP_SLOT_KEYS = ['DL', 'LB', 'DB', 'DFLEX']
export const SLOT_LABELS = {
  QB: 'Quarterback', RB: 'Running back', WR: 'Wide receiver', TE: 'Tight end',
  FLEX: 'Flex (RB / WR / TE)', K: 'Kicker', DEF: 'Team defense', BN: 'Bench', IR: 'Injured reserve',
  DL: 'Defensive line', LB: 'Linebacker', DB: 'Defensive back', DFLEX: 'IDP flex (DL / LB / DB)',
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

/** "2 days", "1 day", "6 hours": how long a trade can wait for an answer (the league stores it in hours). */
export function tradeWindowText(hours) {
  const h = Number(hours) || 48
  if (h % 24 === 0) return `${h / 24} ${h / 24 === 1 ? 'day' : 'days'}`
  return `${h} ${h === 1 ? 'hour' : 'hours'}`
}

/** Divisions only apply to leagues with a head-to-head schedule: guillotine and season-points leagues skip them. */
export const divisionsActive = (league) =>
  !!league.divisions_enabled && !league.guillotine_enabled && !(league.once_enabled && !league.once_head_to_head)
