export const STARTER_SLOTS = ['QB', 'RB', 'WR', 'TE', 'FLEX', 'K', 'DEF', 'DL', 'LB', 'DB', 'DFLEX']
export const BASE_POSITIONS = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF']
export const IDP_POSITIONS = ['DL', 'LB', 'DB']
/** The positions a league uses: IDP positions only when the commissioner turned IDP on. */
export const positionsFor = (league) => (league?.idp_enabled ? [...BASE_POSITIONS, ...IDP_POSITIONS] : BASE_POSITIONS)
export const SLOT_ORDER = [...STARTER_SLOTS, 'BN', 'IR']
export const SLOT_LABEL = { BN: 'Bench', IR: 'IR', DFLEX: 'IDP' }

/** Slots a player of this position may be placed in. */
export function eligibleSlots(position, irEnabled = false) {
  const s = []
  if (STARTER_SLOTS.includes(position) && position !== 'FLEX' && position !== 'DFLEX') s.push(position)
  if (['RB', 'WR', 'TE'].includes(position)) s.push('FLEX')
  if (IDP_POSITIONS.includes(position)) s.push('DFLEX')
  s.push('BN')
  if (irEnabled) s.push('IR')
  return s
}

/** Roster limit = every slot added up. The IR slot only counts while the commissioner has IR turned on. */
export const rosterLimit = (league) =>
  Object.entries(league?.roster_slots ?? {}).reduce((t, [k, n]) => t + (k === 'IR' && !league?.ir_enabled ? 0 : Number(n) || 0), 0)

/** "Brock Purdy" -> "B. Purdy"; team defenses keep their full name. */
export function shortName(full, position, team) {
  if (position === 'DEF') return team ? `${team} D/ST` : (full ?? '')
  if (!full) return ''
  const parts = full.trim().split(/\s+/)
  return parts.length < 2 ? full : `${parts[0][0]}. ${parts.slice(1).join(' ')}`
}

/** ["QB","RB","RB","WR",...] from the league's slot counts, in display order. */
export function expandSlots(slots = {}) {
  return STARTER_SLOTS.flatMap((s) => Array.from({ length: Number(slots[s] ?? 0) }, () => s))
}

export const slotRank = (s) => SLOT_ORDER.indexOf(s)
export const isStarter = (s) => STARTER_SLOTS.includes(s)
export const fmtPts = (v) => Number(v ?? 0).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2 })

/** "Sun 1PM" / "Mon 8:15PM": shortest readable kickoff so a game fits on one line on a phone */
export const kickoffCompact = (iso) => kickoffLabel(iso).replace(':00', '').replace(/\s(AM|PM)/i, '$1')

export function kickoffLabel(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}

/**
 * Row shading for a player: red when his team is on a bye, yellow for an injury designation (Q, D, O...),
 * none for a player on IR (his red IR pill is enough), gray on the bench. IR is checked first.
 * `edge` picks the colored bar on the side of the row ('out' = red, 'gold' = yellow, 'alive' = green).
 */
export function rowShade(p, bench, live) {
  // a starter whose game is on right now is green; bench players stay gray
  if (p && live && !bench) return { bg: 'bg-alive-soft', edge: 'alive' }
  const neutral = { bg: bench ? 'bg-slate-200/60' : 'bg-paper', edge: null }
  if (!p || p.injury_status === 'IR') return neutral
  if (p.on_bye) return { bg: 'bg-out-soft/70', edge: 'out' }
  if (p.injury_status) return { bg: 'bg-gold-soft/70', edge: 'gold' }
  return neutral
}
