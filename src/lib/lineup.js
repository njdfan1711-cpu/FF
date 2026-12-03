export const STARTER_SLOTS = ['QB', 'RB', 'WR', 'TE', 'FLEX', 'K', 'DEF']
export const SLOT_ORDER = [...STARTER_SLOTS, 'BN', 'IR']
export const SLOT_LABEL = { BN: 'Bench', IR: 'IR' }

/** Slots a player of this position may be placed in. */
export function eligibleSlots(position) {
  const s = []
  if (STARTER_SLOTS.includes(position) && position !== 'FLEX') s.push(position)
  if (['RB', 'WR', 'TE'].includes(position)) s.push('FLEX')
  s.push('BN', 'IR')
  return s
}

/** ["QB","RB","RB","WR",...] from the league's slot counts, in display order. */
export function expandSlots(slots = {}) {
  return STARTER_SLOTS.flatMap((s) => Array.from({ length: Number(slots[s] ?? 0) }, () => s))
}

export const slotRank = (s) => SLOT_ORDER.indexOf(s)
export const isStarter = (s) => STARTER_SLOTS.includes(s)
export const fmtPts = (v) => Number(v ?? 0).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2 })

export function kickoffLabel(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}
