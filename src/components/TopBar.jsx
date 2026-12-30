// The navigation shared by every screen: 1) sport, 2) which league or pool, then each screen shows its own tabs.
import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

// Small line icons. Hockey, basketball and baseball are ready for when those sports are added.
const ICONS = {
  football: <><path d="M4 20C2 12 9 3 20 4c1 11-8 18-16 16Z" /><path d="m9 15 6-6M10.5 11.5l2 2M12.5 9.5l2 2" /></>,
  golf: <><path d="m17 3-7 15" /><path d="M10 18c-1 2.5-4 3-6 2l1-2.5 5 .5Z" /><circle cx="17.5" cy="19" r="2" /></>,
  hockey: <><ellipse cx="12" cy="9" rx="9" ry="4" /><path d="M3 9v6c0 2.200 4 4 9 4s9-1.800 9-4V9" /></>,
  basketball: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3v18M6 5.500c3.500 3.500 3.500 9.500 0 13M18 5.500c-3.500 3.500-3.500 9.500 0 13" /></>,
  baseball: <><circle cx="12" cy="12" r="9" /><path d="M6 5c3.500 4 3.500 10 0 14M18 5c-3.500 4-3.500 10 0 14" /></>,
}
export const SPORTS = [{ id: 'football', label: 'Football' }, { id: 'golf', label: 'Golf' }]

export function SportIcon({ sport, size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[sport]}
    </svg>
  )
}

// Playing surfaces behind the header, drawn in code. Each has a base colour dark enough for white text.
// The top 75 units are the part that shows around the controls, so the landmarks live there.
const W = '#fff'
const SCENES = {
  football: { base: '#14532d', art: <>
    {[0, 80, 160, 240, 320].map((x) => <rect key={x} x={x} width="40" height="140" fill={W} opacity=".05" />)}
    <g stroke={W} opacity=".32" strokeWidth="1.5">
      {[0, 40, 80, 120, 160, 200, 240, 280, 320, 360, 400].map((x) => <path key={x} d={`M${x} 0V140`} />)}
      <path d="M0 48H400M0 92H400" strokeDasharray="1.5 6.5" strokeWidth="6" />
    </g>
    <text x="240" y="28" fill={W} opacity=".35" fontSize="17" fontWeight="700" textAnchor="middle">50</text>
  </> },
  golf: { base: '#166534', art: <>
    <path d="M0 0H400V30C330 8 250 2 190 26S60 62 0 40Z" fill="#052e16" opacity=".45" />
    <ellipse cx="262" cy="62" rx="120" ry="42" fill="#4ade80" opacity=".28" />
    <ellipse cx="372" cy="104" rx="46" ry="20" fill="#fde68a" opacity=".45" />
    <ellipse cx="262" cy="66" rx="9" ry="3" fill="#052e16" opacity=".8" />
    <path d="M262 66V12" stroke={W} strokeWidth="2" opacity=".8" />
    <path d="M262 12L290 20L262 29Z" fill="#ef4444" opacity=".9" />
    <circle cx="232" cy="68" r="4" fill={W} opacity=".75" />
  </> },
  hockey: { base: '#1e5f86', art: <>
    <rect width="400" height="140" fill="#bae6fd" opacity=".12" />
    <path d="M20 10l90 40M150 4l60 90M300 20l-70 60M330 100l60-50" stroke={W} opacity=".12" />
    <g fill="none" strokeWidth="3" opacity=".55">
      <path d="M120 0V140M320 0V140" stroke="#60a5fa" /><path d="M235 0V140" stroke="#f87171" />
      <circle cx="235" cy="48" r="32" stroke="#60a5fa" /><circle cx="372" cy="48" r="24" stroke="#f87171" />
    </g>
    <circle cx="235" cy="48" r="4" fill="#60a5fa" />
  </> },
  basketball: { base: '#8a4b16', art: <>
    {Array.from({ length: 20 }, (_, i) => <path key={i} d={`M0 ${i * 7}H400`} stroke="#000" opacity=".12" />)}
    <g fill="none" stroke={W} strokeWidth="2" opacity=".4">
      <circle cx="215" cy="48" r="30" /><path d="M215 0V140" />
      <path d="M400 4H372C312 4 312 116 372 116H400M400 36H340V84H400" />
    </g>
  </> },
  baseball: { base: '#1f5c2e', art: <>
    <path d="M250 150L150 62Q250-22 350 62Z" fill="#b45309" opacity=".6" />
    <path d="M250 118L204 72L250 30L296 72Z" fill="#166534" stroke={W} strokeWidth="2" opacity=".75" />
    <g fill={W} opacity=".9">{[[250, 30], [204, 72], [296, 72]].map(([x, y]) => <path key={`${x}-${y}`} d={`M${x} ${y - 5}l5 5-5 5-5-5Z`} />)}<circle cx="250" cy="72" r="3" /></g>
    <path d="M250 118L130 8M250 118L370 8" stroke={W} opacity=".4" />
  </> },
}

export function Scene({ sport }) {
  const scene = SCENES[sport]
  return (
    <svg className="absolute inset-0 h-full w-full" viewBox="0 0 400 140" preserveAspectRatio="xMidYMin slice" aria-hidden="true" style={{ background: scene.base }}>
      {scene.art}
    </svg>
  )
}

/** label + groups describe the picker: groups = [{ label, options: [{ value, label }] }] */
export default function TopBar({ sport, onSport, label, value, groups, onPick }) {
  return (
    <div className="text-white">
      {/* the sport tabs sit on a solid bar so they are always easy to read; the artwork starts underneath */}
      <div className="bg-ink">
        <div className="mx-auto max-w-3xl px-4 pt-1 sm:px-6">
          <div className="flex items-center gap-1">
            <nav aria-label="Sport" className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
              {SPORTS.map((s) => (
                <button key={s.id} type="button" aria-current={sport === s.id ? 'page' : undefined} onClick={() => sport !== s.id && onSport(s.id)}
                  className={`flex shrink-0 items-center gap-2 border-b-[3px] px-3 py-2.5 text-sm font-semibold ${sport === s.id ? 'border-white text-white' : 'border-transparent text-white/90 hover:text-white'}`}>
                  <SportIcon sport={s.id} />{s.label}
                </button>
              ))}
            </nav>
            <button type="button" className="shrink-0 px-2 py-2 text-sm text-white/90 hover:text-white" onClick={() => supabase.auth.signOut()}>Sign out</button>
          </div>
        </div>
      </div>
      <div className="relative overflow-hidden [text-shadow:0_1px_3px_rgb(0_0_0/0.9)]">
        <Scene sport={sport} />
        {/* fade the artwork out of the solid bar */}
        <div aria-hidden="true" className="absolute inset-x-0 top-0 h-8 bg-gradient-to-b from-ink to-transparent" />
        <div className="relative mx-auto max-w-3xl px-4 pb-3 pt-3 sm:px-6">
        {groups && (
          <label className="mt-2 block">
            <span className="mb-1 block text-xs text-white/75">{label}</span>
            <span className="relative block">
              <select value={value} onChange={(e) => onPick(e.target.value)}
                className="w-full appearance-none rounded-lg border border-line bg-paper py-2.5 pl-3 pr-28 text-base font-semibold text-ink [text-shadow:none]">
                {groups.filter((g) => g.options.length).map((g) => (
                  <optgroup key={g.label} label={g.label}>
                    {g.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </optgroup>
                ))}
              </select>
              <span aria-hidden="true" className="pointer-events-none absolute inset-y-1 right-1 flex items-center gap-1 rounded-md bg-brand px-3 text-sm font-medium text-white [text-shadow:none]">
                Switch <span className="text-xs">▼</span>
              </span>
            </span>
          </label>
        )}
        </div>
      </div>
    </div>
  )
}

/** Football's picker holds fantasy leagues, Survivor pools and the mock draft. */
export function FootballBar({ nav, value, pools, squares }) {
  const [boards, setBoards] = useState([])
  const boardsGiven = !!squares
  useEffect(() => {
    if (!boardsGiven) supabase.rpc('squares_my_pools').then(({ data }) => setBoards(data ?? []))
  }, [boardsGiven])
  const [loaded, setLoaded] = useState([])
  const given = !!pools
  useEffect(() => {
    if (!given) supabase.rpc('survivor_my_pools').then(({ data }) => setLoaded(data ?? []))
  }, [given])
  const groups = [
    // shown only while nothing is chosen yet, so the picker does not look like a league is selected
    { label: 'Choose', options: value ? [] : [{ value: '', label: 'Choose one' }] },
    { label: 'Fantasy leagues', options: nav.memberships.map((m) => ({ value: `league:${m.league_id}`, label: m.leagues.name })) },
    { label: 'Survivor pools', options: (pools ?? loaded).map((p) => ({ value: `survivor:${p.id}`, label: `${p.name} (Survivor)` })) },
    { label: 'Super Bowl squares', options: (squares ?? boards).map((p) => ({ value: `squares:${p.id}`, label: `${p.name} (Squares)` })) },
    { label: 'Practice', options: [{ value: 'mock', label: 'Mock draft' }] },
    { label: 'Add', options: [{ value: 'newleague', label: '+ Join or start a league' }, { value: 'newsurvivor', label: '+ Join or start a Survivor pool' }, { value: 'newsquares', label: '+ Super Bowl squares' }] },
  ]
  return <TopBar sport="football" onSport={nav.sport} label="Your leagues and pools" value={value} groups={groups} onPick={nav.go} />
}
