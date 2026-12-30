// Super Bowl squares: claim squares, draw the numbers, enter quarter scores, print.
import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, Notice, NumInput, Spinner, Stack, TextInput, useAction } from '../ui'
import { FootballBar } from './TopBar'

const QUARTERS = [['q1', '1st quarter'], ['q2', 'Halftime'], ['q3', '3rd quarter'], ['final', 'Final']]
const TEN = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
// conference colours for the two heading bands (also forced on when printing)
const NFC = { background: '#1d4ed8', color: '#fff', WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' }
const AFC = { ...NFC, background: '#b91c1c' }

/** The winning square for a score [NFC, AFC], or null until both of its numbers are drawn. */
export function winningCell(pool, score) {
  if (!score || score.some((v) => v === '' || v == null)) return null
  const col = pool.top_digits?.indexOf(Number(score[0]) % 10) ?? -1
  const row = pool.side_digits?.indexOf(Number(score[1]) % 10) ?? -1
  return col < 0 || row < 0 ? null : row * 10 + col
}

export default function Squares({ nav, start }) {
  const [pools, setPools] = useState(null)
  const [poolId, setPoolId] = useState('')
  const [adding, setAdding] = useState(start.tab === 'new')
  const [error, setError] = useState('')

  const loadPools = useCallback(async (select) => {
    try {
      const rows = unwrap(await supabase.rpc('squares_my_pools'))
      setPools(rows)
      setPoolId(select || (rows.some((p) => p.id === start.pool) ? start.pool : rows[0]?.id) || '')
      setError('')
    } catch (e) { setError(e.message) }
  }, [start.pool])
  useEffect(() => { loadPools() }, [loadPools])

  const showNew = adding || (pools && !pools.length)
  return (
    <>
      <FootballBar nav={nav} squares={pools ?? []} value={!showNew && poolId ? `squares:${poolId}` : ''} />
      <div className="mx-auto max-w-3xl space-y-4 p-3 sm:p-6">
        <h1 className="font-display text-2xl font-medium tracking-wide">Super Bowl squares</h1>
        {error && <Notice tone="error">{error}</Notice>}
        {!pools ? !error && <Spinner /> : showNew
          ? <StartOrJoin onDone={async (id) => { await loadPools(id); setAdding(false) }} />
          : <Board key={poolId} poolId={poolId} />}
      </div>
    </>
  )
}

function StartOrJoin({ onDone }) {
  const [title, setTitle] = useState('')
  const [code, setCode] = useState('')
  const [printing, setPrinting] = useState(false)
  const create = useAction()
  const join = useAction()
  const go = (act, fn, args) => (e) => {
    e.preventDefault()
    act.run(async () => onDone(unwrap(await supabase.rpc(fn, args))), '')
  }
  return (
    <Stack>
      <Card title="Start a board" subtitle="Free. Share the code, or type names in yourself.">
        <form className="space-y-3" onSubmit={go(create, 'squares_create', { p_title: title })}>
          <Field label="Board name"><TextInput required maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
          <ActionStatus error={create.error} />
          <Button type="submit" disabled={create.busy}>Create board</Button>
        </form>
      </Card>
      <Card title="Join a board">
        <form className="space-y-3" onSubmit={go(join, 'squares_join', { p_code: code })}>
          <Field label="Board code"><TextInput required value={code} onChange={(e) => setCode(e.target.value)} /></Field>
          <ActionStatus error={join.error} />
          <Button type="submit" disabled={join.busy}>Join board</Button>
        </form>
      </Card>
      <Card title="Fill it out on paper" subtitle="An empty board with blank number boxes. Type team names or write them in.">
        <Button variant="secondary" onClick={() => setPrinting(true)}>Print a blank sheet</Button>
      </Card>
      {printing && <PrintSheet pool={null} onDone={() => setPrinting(false)} />}
    </Stack>
  )
}

function Board({ poolId }) {
  const [pool, setPool] = useState(null)
  const [cell, setCell] = useState(null)
  const [name, setName] = useState('')
  const [printing, setPrinting] = useState('')
  const [copied, setCopied] = useState(false)
  const act = useAction()
  const { run } = act

  const load = useCallback(async () => setPool(unwrap(await supabase.rpc('squares_view', { p_pool: poolId }))), [poolId])
  useEffect(() => {
    run(load, '')
    // others may be claiming squares or the organizer entering scores
    const t = setInterval(() => { if (!document.hidden) load().catch(() => {}) }, 20_000)
    return () => clearInterval(t)
  }, [load, run])

  if (!pool) return act.error ? <Notice tone="error">{act.error}</Notice> : <Spinner />
  const byCell = Object.fromEntries(pool.cells.map((c) => [c.cell, c]))
  const winners = QUARTERS.map(([k, label]) => ({ k, label, score: pool.scores[k], cell: winningCell(pool, pool.scores[k]) })).filter((w) => w.cell != null)
  const drawStarted = !!(pool.top_digits || pool.side_digits)
  const locked = drawStarted || Object.keys(pool.scores).length > 0
  const full = pool.cells.length === 100
  const admin = pool.is_organizer
  const canEdit = (c) => admin || (!locked && (!c || c.mine))

  const open = (i) => { if (canEdit(byCell[i])) { setCell(i); setName(byCell[i]?.name ?? name); act.setError('') } }
  const draw = (axis, index) => act.run(async () => {
    unwrap(await supabase.rpc('squares_draw', { p_pool: pool.id, p_axis: axis, p_index: index }))
    await load()
  }, '')
  // a number box: the drawn digit, or for the organizer of a full board, a button that draws it
  const header = (axis, i) => {
    const n = (axis === 'top' ? pool.top_digits : pool.side_digits)?.[i]
    if (n != null) return n
    if (!admin || !full) return '?'
    return (
      <button type="button" disabled={act.busy} onClick={() => draw(axis, i)} aria-label={`Draw number for ${axis === 'top' ? 'column' : 'row'} ${i + 1}`}
        className="h-full min-h-9 w-full animate-pulse text-base font-bold underline">?</button>
    )
  }
  const undrawn = TEN.some((i) => pool.top_digits?.[i] == null || pool.side_digits?.[i] == null)

  const save = (value) => act.run(async () => {
    unwrap(await supabase.rpc('squares_set_cell', { p_pool: pool.id, p_cell: cell, p_name: value }))
    await load()
    setCell(null)
  }, '')

  return (
    <Stack>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-xl">{pool.title}</h2>
          <p className="text-sm text-muted">{pool.cells.length} of 100 taken{pool.max_per_person ? `, ${pool.max_per_person} each at most` : ''}</p>
        </div>
        <Button variant="secondary" small onClick={() => navigator.clipboard.writeText(pool.invite_code).then(() => setCopied(true))}>{copied ? 'Copied' : `Code ${pool.invite_code}`}</Button>
      </div>
      {pool.notes && <p className="whitespace-pre-line rounded-lg bg-mist px-3 py-2 text-sm">{pool.notes}</p>}
      <p className="text-sm text-muted">{locked ? 'Squares are locked.' : 'Tap a square to put a name in it. Numbers are drawn once all 100 are filled.'}</p>
      {admin && full && undrawn && (
        <div className="space-y-2">
          <Notice tone="warn">All squares are filled. Tap each ? on the top and side to draw its number. A drawn number cannot be changed.</Notice>
          <Button variant="secondary" small disabled={act.busy} onClick={async () => { await draw('top', null); await draw('side', null) }}>Draw all remaining</Button>
        </div>
      )}

      <div className="overflow-x-auto">
        <div className="min-w-[640px]">
          <div style={NFC} className="mb-1 ml-7 rounded-md py-2 text-base font-bold"><span className="sticky left-8 px-3">NFC{pool.team_top && `: ${pool.team_top}`}</span></div>
          <div className="flex">
            <div style={AFC} className="mr-1 flex w-6 shrink-0 rotate-180 items-center justify-center rounded-md text-base font-bold [writing-mode:vertical-rl]">AFC{pool.team_side && `: ${pool.team_side}`}</div>
            <table className="flex-1 table-fixed border-collapse text-center text-xs">
              <thead><tr><th className="w-7 border border-line bg-mist" />{TEN.map((c) => <th key={c} style={NFC} className="border border-line py-1.5 text-base">{header('top', c)}</th>)}</tr></thead>
              <tbody>
                {TEN.map((r) => (
                  <tr key={r}>
                    <th style={AFC} className="border border-line text-base">{header('side', r)}</th>
                    {TEN.map((c) => {
                      const i = r * 10 + c
                      const x = byCell[i]
                      const won = winners.some((w) => w.cell === i)
                      return (
                        <td key={c} className={`h-12 border border-line p-0 ${won ? 'bg-gold-soft font-bold' : x?.mine ? 'bg-brand-soft' : cell === i ? 'bg-mist' : 'bg-paper'}`}>
                          <button type="button" onClick={() => open(i)} aria-label={`Row ${r + 1}, column ${c + 1}: ${x?.name ?? 'open'}`} className="h-full w-full break-all px-0.5 leading-tight">{x?.name}</button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {cell != null && (
        <form className="sticky bottom-2 space-y-2 rounded-xl border border-line bg-paper p-3 shadow-lg" onSubmit={(e) => { e.preventDefault(); save(name) }}>
          <Field label={`Name for row ${Math.floor(cell / 10) + 1}, column ${(cell % 10) + 1}`}>
            <TextInput autoFocus required maxLength={24} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" small disabled={act.busy}>Save square</Button>
            {byCell[cell] && <Button variant="secondary" small disabled={act.busy} onClick={() => save(null)}>Clear square</Button>}
            <Button variant="ghost" small onClick={() => setCell(null)}>Cancel</Button>
          </div>
        </form>
      )}
      <ActionStatus error={act.error} />

      <Card title="Winners">
        {!winners.length ? <p className="text-sm text-muted">Winners show once the organizer enters a score.</p> : winners.map((w) => (
          <div key={w.k} className="flex justify-between border-b border-line py-2 text-sm">
            <span>{w.label} (NFC {w.score[0]}, AFC {w.score[1]})</span><strong>{byCell[w.cell]?.name ?? 'Empty square'}</strong>
          </div>
        ))}
      </Card>

      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => setPrinting('filled')}>Print this board</Button>
        <Button variant="secondary" onClick={() => setPrinting('blank')}>Print a blank sheet</Button>
      </div>

      {admin && <Organizer key={JSON.stringify([pool.team_top, pool.team_side, pool.max_per_person, pool.notes, pool.scores])} pool={pool} onSaved={load} />}
      {printing && <PrintSheet pool={printing === 'filled' ? pool : null} onDone={() => setPrinting('')} />}
    </Stack>
  )
}

function Organizer({ pool, onSaved }) {
  const [top, setTop] = useState(pool.team_top)
  const [side, setSide] = useState(pool.team_side)
  const [max, setMax] = useState(String(pool.max_per_person))
  const [notes, setNotes] = useState(pool.notes)
  const [scores, setScores] = useState(() => Object.fromEntries(QUARTERS.map(([k]) => [k, (pool.scores[k] ?? ['', '']).map(String)])))
  const act = useAction()

  const save = (e) => {
    e.preventDefault()
    act.run(async () => {
      const entered = Object.fromEntries(Object.entries(scores).filter(([, v]) => v.every((x) => x !== '')).map(([k, v]) => [k, v.map(Number)]))
      unwrap(await supabase.rpc('squares_update', { p_pool: pool.id, p_top: top, p_side: side, p_max: Number(max || 0), p_notes: notes, p_scores: entered }))
      await onSaved()
    })
  }
  return (
    <Card title="Organizer">
      <form className="space-y-3" onSubmit={save}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="NFC team (optional)"><TextInput maxLength={30} value={top} onChange={(e) => setTop(e.target.value)} /></Field>
          <Field label="AFC team (optional)"><TextInput maxLength={30} value={side} onChange={(e) => setSide(e.target.value)} /></Field>
        </div>
        <Field label="Squares per person" hint="0 is no limit"><NumInput min="0" max="100" step="1" value={max} onChange={setMax} /></Field>
        <Field label="Rules or notes everyone sees"><TextInput maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <div className="text-sm font-medium">Total score at the end of each period (NFC, AFC)</div>
        {QUARTERS.map(([k, label]) => (
          <div key={k} className="grid grid-cols-[1fr_5rem_5rem] items-center gap-2 text-sm">
            <span>{label}</span>
            {[0, 1].map((i) => <NumInput key={i} min="0" step="1" aria-label={`${label}, ${i ? 'AFC' : 'NFC'}`} placeholder={i ? 'AFC' : 'NFC'} value={scores[k][i]}
              onChange={(v) => setScores((s) => ({ ...s, [k]: s[k].map((x, j) => (j === i ? v : x)) }))} />)}
          </div>
        ))}
        <ActionStatus error={act.error} done={act.done} />
        <Button type="submit" disabled={act.busy}>Save</Button>
      </form>
    </Card>
  )
}

/** A landscape sheet that is the only thing on the page while printing. pool = null prints a blank one. */
export function PrintSheet({ pool, onDone }) {
  useEffect(() => {
    document.body.classList.add('squares-printing')
    const t = setTimeout(() => window.print(), 100)
    return () => { clearTimeout(t); document.body.classList.remove('squares-printing') }
  }, [])
  const byCell = Object.fromEntries((pool?.cells ?? []).map((c) => [c.cell, c.name]))
  const line = '______________________'
  const [nfc, setNfc] = useState(pool?.team_top ?? '')
  const [afc, setAfc] = useState(pool?.team_side ?? '')
  return createPortal(
    <div className="squares-sheet">
      <style>{`
        .squares-sheet { position: fixed; inset: 0; z-index: 100; overflow: auto; background: #fff; color: #000; padding: 12px; }
        .squares-sheet table { width: 100%; table-layout: fixed; border-collapse: collapse; }
        .squares-sheet td, .squares-sheet th { border: 1.5px solid #000; height: 0.6in; text-align: center; font-size: 11px; overflow-wrap: anywhere; }
        .squares-sheet th { font-size: 18px; height: 0.4in; }
        @media print {
          @page { size: landscape; margin: 0.35in; }
          body.squares-printing > #root { display: none; }
          .squares-sheet { position: static; overflow: visible; padding: 0; }
          .squares-sheet .no-print { display: none !important; }
        }
      `}</style>
      <div className="no-print" style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <Button small onClick={() => window.print()}>Print</Button>
        <Button small variant="secondary" onClick={onDone}>Close</Button>
      </div>
      <div className="no-print" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
        <Field label="NFC team (optional)"><TextInput maxLength={30} value={nfc} onChange={(e) => setNfc(e.target.value)} /></Field>
        <Field label="AFC team (optional)"><TextInput maxLength={30} value={afc} onChange={(e) => setAfc(e.target.value)} /></Field>
      </div>
      <h1 style={{ fontSize: 20, fontWeight: 700, textAlign: 'center' }}>{pool?.title ?? 'Super Bowl squares'}</h1>
      <div style={{ ...NFC, textAlign: 'center', fontSize: 18, fontWeight: 700, padding: '5px 0', margin: '6px 0 4px 34px' }}>NFC: {nfc || line}</div>
      <div style={{ display: 'flex', alignItems: 'stretch', gap: 6 }}>
        <div style={{ ...AFC, writingMode: 'vertical-rl', transform: 'rotate(180deg)', textAlign: 'center', fontSize: 18, fontWeight: 700, width: 30, flexShrink: 0 }}>AFC: {afc || line}</div>
        <table>
          <thead><tr><th />{TEN.map((c) => <th key={c}>{pool?.top_digits?.[c]}</th>)}</tr></thead>
          <tbody>{TEN.map((r) => <tr key={r}><th>{pool?.side_digits?.[r]}</th>{TEN.map((c) => <td key={c}>{byCell[r * 10 + c]}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <p style={{ fontSize: 12, marginTop: 8 }}>1st quarter: ________ &nbsp; Halftime: ________ &nbsp; 3rd quarter: ________ &nbsp; Final: ________</p>
      {pool?.notes && <p style={{ fontSize: 12 }}>{pool.notes}</p>}
    </div>,
    document.body,
  )
}
