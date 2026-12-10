import { ChevronLeft, ChevronRight } from 'lucide-react'

/** ‹ Week 13 › pill: previous / next arrows around a week picker. */
export default function WeekStepper({ week, curWeek, showNow, onChange }) {
  const weeks = Array.from({ length: 17 }, (_, i) => i + 1)
  const btn = 'flex h-9 w-9 items-center justify-center text-ink hover:bg-brand-soft disabled:opacity-30'
  return (
    <div className="inline-flex items-center overflow-hidden rounded-full border border-line bg-paper">
      <button type="button" aria-label="Previous week" className={btn} disabled={week <= 1} onClick={() => onChange(week - 1)}><ChevronLeft size={18} /></button>
      <select aria-label="Week" value={week} onChange={(e) => onChange(Number(e.target.value))}
        className="h-9 border-x border-line bg-transparent px-2 text-center text-sm font-medium text-ink focus:outline-none">
        {weeks.map((w) => <option key={w} value={w}>Week {w}{showNow && w === curWeek ? ' (now)' : ''}</option>)}
      </select>
      <button type="button" aria-label="Next week" className={btn} disabled={week >= 17} onClick={() => onChange(week + 1)}><ChevronRight size={18} /></button>
    </div>
  )
}
