import { useEffect, useMemo, useState } from 'react'
import { X } from 'lucide-react'
import { supabase, unwrap } from '../lib/supabase'
import { Badge, Spinner, useLeague } from '../ui'
import { fmtPts } from '../lib/lineup'
import { loadPlayerInfo } from '../lib/playerInfo'
import TeamLogo from './TeamLogo'
import StatusPills from './StatusPills'

const G = {
  passing: { g: 'Passing', cols: [['pass_cmp', 'Cmp'], ['pass_att', 'Att'], ['pass_yds', 'Yds'], ['pass_td', 'TD'], ['pass_int', 'Int'], ['pass_sacked', 'Sack']] },
  returns: { g: 'Returns', cols: [['kr_yds', 'KR yds'], ['pr_yds', 'PR yds']] },
  rushing: { g: 'Rushing', cols: [['rush_att', 'Att'], ['rush_yds', 'Yds'], ['rush_td', 'TD']] },
  receiving: { g: 'Receiving', cols: [['rec', 'Rec'], ['rec_yds', 'Yds'], ['rec_td', 'TD']] },
  fumbles: { g: 'Fumbles', cols: [['fum_lost', 'Lost']] },
  kicking: { g: 'Kicking', cols: [['fg_made', 'FG'], ['fg_att', 'Att'], ['fg_yds', 'Yds'], ['fg_40_49', '40-49'], ['fg_50_plus', '50+'], ['xp_made', 'XP'], ['xp_att', 'XPA']] },
  defense: { g: 'Defense', cols: [['def_sacks', 'Sck'], ['def_int', 'Int'], ['def_fum_rec', 'Fum'], ['def_tds', 'TD'], ['def_safeties', 'Saf'], ['def_blocked_kicks', 'Blk']] },
  idp: { g: 'Defense', cols: [['idp_solo', 'Solo'], ['idp_ast', 'Ast'], ['idp_sacks', 'Sck'], ['idp_tfl', 'TFL'], ['idp_qb_hits', 'Hit'], ['idp_pd', 'PD'], ['idp_int', 'Int'], ['idp_fum_rec', 'Fum'], ['idp_td', 'TD']] },
  allowed: { g: 'Allowed', cols: [['def_pts_allowed', 'Pts'], ['def_yds_allowed', 'Yds']] },
  special: { g: 'Special teams', cols: [['st_tds', 'TD']] },
}
const BY_POS = {
  QB: [G.passing, G.rushing, G.fumbles],
  RB: [G.rushing, G.receiving, G.fumbles],
  WR: [G.receiving, G.rushing, G.fumbles],
  TE: [G.receiving, G.rushing, G.fumbles],
  K: [G.kicking],
  DEF: [G.defense, G.allowed, G.special],
  DL: [G.idp],
  LB: [G.idp],
  DB: [G.idp],
}
const POS_TONE = { QB: 'brand', RB: 'alive', WR: 'gold', TE: 'out', K: 'neutral', DEF: 'neutral', DL: 'neutral', LB: 'neutral', DB: 'neutral' }

const cellNum = (v) => (v === null || v === undefined ? '–' : Number(v) % 1 ? Number(v).toFixed(1) : String(Number(v)))

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '')

/** "6 rec, 70 yds, 1 TD" style summary of the player's most recent finished game, from our own stats. */
function lastGameSummary(rows, pos) {
  const r = [...rows].reverse().find((x) => !x.bye && x.stats && x.status === 'post')
  if (!r) return null
  const n = (k) => Number(r.stats?.[k] ?? 0)
  const rush = n('rush_att') || n('rush_yds') ? `${n('rush_att')} carries for ${n('rush_yds')} yds${n('rush_td') ? `, ${n('rush_td')} TD` : ''}` : ''
  const rec = n('rec') || n('rec_yds') ? `${n('rec')} catches for ${n('rec_yds')} yds${n('rec_td') ? `, ${n('rec_td')} TD` : ''}` : ''
  const pass = n('pass_yds') || n('pass_td') ? `${n('pass_yds')} pass yds, ${n('pass_td')} TD, ${n('pass_int')} INT` : ''
  const kick = n('fg_att') || n('xp_att') || n('xp_made') ? `${n('fg_made')}/${n('fg_att')} FG, ${n('xp_made')}/${n('xp_att') || n('xp_made')} XP` : ''
  const def = r.stats?.def_pts_allowed !== null && r.stats?.def_pts_allowed !== undefined
    ? `${n('def_pts_allowed')} points allowed, ${n('def_sacks')} sacks, ${n('def_int')} INT, ${n('def_fum_rec')} fumble recoveries` : ''
  const idp = n('idp_solo') || n('idp_ast') || n('idp_sacks') || n('idp_int') || n('idp_pd') || n('idp_fum_rec') || n('idp_td')
    ? [`${n('idp_solo') + n('idp_ast')} tackles (${n('idp_solo')} solo)`, n('idp_sacks') ? `${n('idp_sacks')} sack${n('idp_sacks') === 1 ? '' : 's'}` : '', n('idp_tfl') ? `${n('idp_tfl')} TFL` : '',
        n('idp_int') ? `${n('idp_int')} INT` : '', n('idp_pd') ? `${n('idp_pd')} PD` : '', n('idp_fum_rec') ? `${n('idp_fum_rec')} fumble rec` : '', n('idp_td') ? `${n('idp_td')} TD` : ''].filter(Boolean).join(', ')
    : ''
  const fum = n('fum_lost') ? `${n('fum_lost')} fumble${n('fum_lost') === 1 ? '' : 's'} lost` : ''
  const order = pos === 'QB' ? [pass, rush, fum] : pos === 'RB' ? [rush, rec, fum] : pos === 'K' ? [kick] : pos === 'DEF' ? [def] : ['DL', 'LB', 'DB'].includes(pos) ? [idp] : [rec, rush, fum]
  const won = r.team_score > r.opp_score, tie = r.team_score === r.opp_score
  return {
    head: `Week ${r.week}, ${r.is_home ? 'vs' : '@'} ${r.opp}: ${tie ? 'T' : won ? 'W' : 'L'} ${r.team_score}–${r.opp_score}`,
    line: order.filter(Boolean).join(' · ') || 'No stats recorded',
    points: r.points,
  }
}

function Section({ title, children }) {
  return (
    <section className="rounded-lg border border-rule">
      <h3 className="border-b border-rule bg-mist px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted">{title}</h3>
      <div className="p-3 text-sm text-ink">{children}</div>
    </section>
  )
}

function InfoTab({ playerId, prof, last, info, infoError }) {
  const comment = prof?.injury_comment
  return (
    <div className="space-y-3">
      <Section title="Injury status">
        {prof?.injury_status ? (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2"><StatusPills status={prof.injury_status} note={prof.injury_note} />{prof.injury_note && <span>{prof.injury_note}</span>}</div>
            {comment && <p className="text-muted">{comment}</p>}
          </div>
        ) : <p className="text-muted">No injury listed.</p>}
      </Section>

      <Section title="Last game">
        {last ? (
          <div>
            <div className="font-medium">{last.head}</div>
            <div className="text-muted">{last.line}</div>
            <div className="mt-1 text-xs text-muted">{fmtPts(last.points)} fantasy points in your league</div>
          </div>
        ) : <p className="text-muted">No finished games yet this season.</p>}
      </Section>

      <Section title="Practice report">
        {info === null && !infoError ? <Spinner /> : info?.practice?.length ? (
          <ul className="space-y-1.5">
            {info.practice.map((p, i) => <li key={i}>{p.text}{p.date ? <span className="ml-1 text-xs text-muted">({fmtDate(p.date)})</span> : null}</li>)}
          </ul>
        ) : <p className="text-muted">No practice report found for this week.</p>}
      </Section>

      <Section title="Latest news">
        {infoError ? <p className="text-out">Couldn’t load news: {infoError}</p>
          : info === null ? <Spinner />
          : info.defense ? <p className="text-muted">Team defenses don’t have player news.</p>
          : info.news?.length ? (
            <ul className="space-y-3">
              {info.news.map((n, i) => (
                <li key={i}>
                  <div className="font-medium">{n.headline}</div>
                  {n.summary && <p className="mt-0.5 text-muted">{n.summary}</p>}
                  <div className="mt-0.5 text-xs text-muted">{[fmtDate(n.date), n.source].filter(Boolean).join(' · ')}</div>
                </li>
              ))}
            </ul>
          ) : <p className="text-muted">No recent news found.</p>}
      </Section>

      {info?.bio && (
        <Section title="Bio">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted">
            {info.bio.jersey && <span>#{info.bio.jersey}</span>}
            {info.bio.age && <span>Age {info.bio.age}</span>}
            {info.bio.height && <span>{info.bio.height}</span>}
            {info.bio.weight && <span>{info.bio.weight}</span>}
            {info.bio.college && <span>{info.bio.college}</span>}
            {info.bio.experience !== null && info.bio.experience !== undefined && <span>{info.bio.experience} yr{info.bio.experience === 1 ? '' : 's'} pro</span>}
          </div>
        </Section>
      )}
      {/^\d+$/.test(playerId) && (
        <p className="text-xs"><a className="text-brand hover:underline" href={`https://www.espn.com/nfl/player/_/id/${playerId}`} target="_blank" rel="noreferrer">Open full ESPN player page</a></p>
      )}
    </div>
  )
}

function Result({ r }) {
  if (r.status === 'post') {
    const w = r.team_score > r.opp_score, t = r.team_score === r.opp_score
    return (
      <span>
        Final <span className={t ? 'text-muted' : w ? 'font-semibold text-alive' : 'font-semibold text-out'}>{t ? 'T' : w ? 'W' : 'L'} {r.team_score}–{r.opp_score}</span>
      </span>
    )
  }
  if (r.status === 'in') return <span className="font-medium text-brand-dark">Live {r.team_score}–{r.opp_score}</span>
  return <span className="text-muted">{new Date(r.kickoff_time).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
}

function PlayerStatsModal({ playerId, name, position, team, onClose }) {
  const { league } = useLeague()
  const [info, setInfo] = useState({ position, team })
  const [log, setLog] = useState(null)
  const [error, setError] = useState('')
  const [tab, setTab] = useState('stats')
  const [prof, setProf] = useState(null)       // bye week, owner, injury (database file 18)
  const [news, setNews] = useState(null)       // ESPN notes, loaded when the Info tab is opened
  const [newsError, setNewsError] = useState('')

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const rows = unwrap(await supabase.rpc('player_game_log', { p_league: league.id, p_player: playerId, p_season: league.current_season }))
        if (alive) setLog(rows)
        if (alive && (!position || !team)) {
          const p = unwrap(await supabase.from('players').select('position, nfl_team').eq('id', playerId).maybeSingle())
          if (alive && p) setInfo({ position: p.position, team: p.nfl_team })
        }
      } catch (e) { if (alive) { setError(e.message); setLog([]) } }
    })()
    return () => { alive = false }
  }, [league.id, league.current_season, playerId, position, team])

  useEffect(() => {
    let alive = true
    supabase.rpc('player_profile', { p_league: league.id, p_player: playerId }).then(({ data }) => {
      if (alive && data?.[0]) setProf(data[0])
    })
    return () => { alive = false }
  }, [league.id, playerId])

  useEffect(() => {
    if (tab !== 'info' || news !== null || newsError) return undefined
    let alive = true
    loadPlayerInfo(playerId).then((d) => { if (alive) setNews(d) }).catch((e) => { if (alive) setNewsError(e.message) })
    return () => { alive = false }
  }, [tab, playerId, news, newsError])

  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const pos = prof?.position ?? info.position
  const teamAbbr = prof?.nfl_team ?? info.team
  // a receiver who throws a pass, or any player who returns kicks, gets those columns too
  const groups = useMemo(() => {
    const base = [...(BY_POS[pos] ?? BY_POS.WR)]
    const any = (k) => (log ?? []).some((r) => Number(r.stats?.[k] ?? 0) > 0)
    if (!base.includes(G.passing) && any('pass_att')) base.push(G.passing)
    if (!['K', 'DEF'].includes(pos) && (any('kr_yds') || any('pr_yds'))) base.push(G.returns)
    return base
  }, [pos, log])
  const flat = groups.flatMap((g) => g.cols.map(([k]) => k))

  const { rows, totals, played, avg } = useMemo(() => {
    const out = []
    const byWeek = new Map((log ?? []).map((r) => [r.week, r]))
    const maxWeek = Math.max(0, ...byWeek.keys())
    for (let w = 1; w <= maxWeek; w += 1) out.push(byWeek.get(w) ?? { week: w, bye: true })
    const scored = (log ?? []).filter((r) => r.points !== null && r.points !== undefined)
    const tot = {}
    flat.forEach((k) => { tot[k] = scored.reduce((s, r) => s + Number(r.stats?.[k] ?? 0), 0) })
    const pts = scored.reduce((s, r) => s + Number(r.points), 0)
    return { rows: out, totals: { ...tot, points: pts }, played: scored.length, avg: scored.length ? pts / scored.length : 0 }
  }, [log, flat.join()])

  const last = useMemo(() => lastGameSummary(rows, pos), [rows, pos])

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/50 sm:items-center sm:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label={`${name} stats`} className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-t-2xl border border-line bg-paper shadow-xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-line p-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <TeamLogo abbr={teamAbbr} size={28} />
              <h2 className="truncate font-display text-2xl tracking-wide text-ink">{name}</h2>
              {pos && <Badge tone={POS_TONE[pos]}>{pos}</Badge>}
              {teamAbbr && <span className="text-sm text-muted">{teamAbbr}</span>}
            </div>
            {prof && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                {league.once_enabled ? null : prof.owner_team_id
                  ? <Badge tone="neutral">On {prof.owner_team_name}{prof.owner_name ? ` · GM ${prof.owner_name}` : ''}</Badge>
                  : <Badge tone="alive">Free agent · {prof.locked ? 'locked until Tuesday' : 'available'}</Badge>}
                {prof.bye_week ? <Badge tone="neutral">Bye: Week {prof.bye_week}</Badge> : null}
                <StatusPills status={prof.injury_status} note={prof.injury_note} />
              </div>
            )}
            <div className="mt-2 flex flex-wrap gap-2 text-xs">
              <Badge tone="brand">{fmtPts(totals.points)} pts this season</Badge>
              <Badge tone="neutral">{fmtPts(avg)} per game</Badge>
              <Badge tone="neutral">{played} game{played === 1 ? '' : 's'}</Badge>
            </div>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded p-1 text-muted hover:bg-mist"><X size={20} /></button>
        </div>

        <div role="tablist" className="flex gap-1 border-b border-line px-4">
          {[['stats', 'Stats'], ['info', 'News & info']].map(([id, label]) => (
            <button key={id} role="tab" type="button" aria-selected={tab === id} onClick={() => setTab(id)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${tab === id ? 'border-brand text-brand-dark' : 'border-transparent text-muted hover:text-ink'}`}>{label}</button>
          ))}
        </div>

        <div className="overflow-auto p-4">
          {error && <p className="mb-2 text-sm text-out">{error}</p>}
          {tab === 'info' ? (
            <InfoTab playerId={playerId} prof={prof} last={last} info={news} infoError={newsError} />
          ) : log === null ? <Spinner /> : rows.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">No games found. Load the NFL schedule under Commissioner tools → NFL data.</p>
          ) : (
            <table className="w-full min-w-max border-separate border-spacing-0 text-sm">
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-brand-dark">
                  <th colSpan={5} className="rounded-tl-lg bg-brand-soft px-2 py-1 text-left font-medium">Game</th>
                  {groups.map((g, i) => (
                    <th key={g.g} colSpan={g.cols.length} className={`border-l border-paper bg-brand-soft px-2 py-1 text-center font-medium ${i === groups.length - 1 ? 'rounded-tr-lg' : ''}`}>{g.g}</th>
                  ))}
                </tr>
                <tr className="text-xs text-muted">
                  <th className="sticky left-0 bg-paper px-2 py-2 text-left font-medium">Wk</th>
                  <th className="px-2 py-2 text-left font-medium">Opp</th>
                  <th className="px-2 py-2 text-left font-medium">Result</th>
                  <th className="px-2 py-2 text-right font-medium" title="Average of this player's earlier games this season. There is no outside projection feed.">Proj*</th>
                  <th className="px-2 py-2 text-right font-medium text-ink">Fan pts</th>
                  {groups.flatMap((g) => g.cols.map(([k, label]) => <th key={k} className="px-2 py-2 text-right font-medium">{label}</th>))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => r.bye ? (
                  <tr key={r.week} className="text-muted">
                    <td className="sticky left-0 border-t border-line bg-paper px-2 py-2">{r.week}</td>
                    <td colSpan={4 + flat.length} className="border-t border-line px-2 py-2 italic">Bye week</td>
                  </tr>
                ) : (
                  <tr key={r.week} className="even:bg-mist/60">
                    <td className="sticky left-0 border-t border-line bg-paper px-2 py-2 font-medium">{r.week}</td>
                    <td className="whitespace-nowrap border-t border-line px-2 py-2">
                      {r.is_home ? 'vs' : '@'} <span className="font-medium">{r.opp}</span>
                    </td>
                    <td className="whitespace-nowrap border-t border-line px-2 py-2"><Result r={r} /></td>
                    <td className="border-t border-line px-2 py-2 text-right tabular-nums text-muted">{r.proj === null || r.proj === undefined ? '–' : fmtPts(r.proj)}</td>
                    <td className="border-t border-line px-2 py-2 text-right font-semibold tabular-nums text-ink">{r.points === null || r.points === undefined ? '–' : fmtPts(r.points)}</td>
                    {flat.map((k) => {
                      const v = r.stats?.[k]
                      return <td key={k} className={`border-t border-line px-2 py-2 text-right tabular-nums ${!v || Number(v) === 0 ? 'text-muted/60' : ''}`}>{r.stats ? cellNum(v) : '–'}</td>
                    })}
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td className="sticky left-0 border-t-2 border-line bg-paper px-2 py-2">Total</td>
                  <td colSpan={3} className="border-t-2 border-line px-2 py-2 text-xs font-normal text-muted">{played} game{played === 1 ? '' : 's'}</td>
                  <td className="border-t-2 border-line px-2 py-2 text-right tabular-nums text-ink">{fmtPts(totals.points)}</td>
                  {flat.map((k) => <td key={k} className="border-t-2 border-line px-2 py-2 text-right tabular-nums">{cellNum(totals[k])}</td>)}
                </tr>
              </tbody>
            </table>
          )}
          {tab === 'stats' && (
            <p className="mt-3 text-xs text-muted">
              Fantasy points use your league&apos;s scoring. *Proj is the average of this player&apos;s earlier games this season, not an outside projection.
            </p>
          )}
        </div>
      </div>
    </div>
  )
}

/** A player's name that opens a week-by-week stats window when clicked. */
export default function PlayerLink({ id, name, position, team, className = '', children }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title={`${name}: full stats`}
        className={`text-left underline-offset-2 hover:text-brand-dark hover:underline focus-visible:underline ${className}`}>
        {children ?? name}
      </button>
      {open && <PlayerStatsModal playerId={id} name={name} position={position} team={team} onClose={() => setOpen(false)} />}
    </>
  )
}
