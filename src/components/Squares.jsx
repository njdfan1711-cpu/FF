// Super Bowl squares: claim squares, draw numbers, enter quarter scores, print.
import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, Notice, NumInput, Spinner, Stack, TextInput, useAction } from '../ui'
import { FootballBar } from './TopBar'

const QUARTERS = [['q1', '1st quarter'], ['q2', 'Halftime'], ['q3', '3rd quarter'], ['final', 'Final']]
const TEN = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]

/** The winning square for a score, or null until the numbers are drawn and both scores are in. */
export function winningCell(pool, score) {
  if (!pool.top_digits || !score || score.some((v) => v === '' || v == null)) return null
  const col = pool.top_digits.indexOf(Number(score[0]) % 10)
  const row = pool.side_digits.indexOf(Number(score[1]) % 10)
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
      <Card title="Fill it out on paper" subtitle="An empty sheet with blank names, teams and numbers.">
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
  const drawn = !!pool.top_digits
  const admin = pool.is_organizer
  const canEdit = (c) => admin || (!drawn && (!c || c.mine))

  const open = (i) => { if (canEdit(byCell[i])) { setCell(i); setName(byCell[i]?.name ?? name); act.setError('') } }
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
      {!drawn && <p className="text-sm text-muted">Tap a square to put a name in it. Numbers appear after the draw.</p>}

      <div className="overflow-x-auto">
        <div className="min-w-[640px]">
          <div className="mb-1 text-center text-sm font-semibold">{pool.team_top}</div>
          <div className="flex">
            <div className="flex w-6 items-center justify-center text-sm font-semibold [writing-mode:vertical-rl] rotate-180">{pool.team_side}</div>
            <table className="flex-1 table-fixed border-collapse text-center text-xs">
              <thead><tr><th className="w-7 border border-line bg-mist" />{TEN.map((c) => <th key={c} className="border border-line bg-brand py-1.5 text-base text-white">{drawn ? pool.top_digits[c] : '?'}</th>)}</tr></thead>
              <tbody>
                {TEN.map((r) => (
                  <tr key={r}>
                    <th className="border border-line bg-brand text-base text-white">{drawn ? pool.side_digits[r] : '?'}</th>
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
        {!winners.length ? <p className="text-sm text-muted">Winners show once the numbers are drawn and the organizer enters a score.</p> : winners.map((w) => (
          <div key={w.k} className="flex justify-between border-b border-line py-2 text-sm">
            <span>{w.label} ({w.score[0]} to {w.score[1]})</span><strong>{byCell[w.cell]?.name ?? 'Empty square'}</strong>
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
  const [confirm, setConfirm] = useState(false)
  const act = useAction()

  const save = (e) => {
    e.preventDefault()
    act.run(async () => {
      const entered = Object.fromEntries(Object.entries(scores).filter(([, v]) => v.every((x) => x !== '')).map(([k, v]) => [k, v.map(Number)]))
      unwrap(await supabase.rpc('squares_update', { p_pool: pool.id, p_top: top, p_side: side, p_max: Number(max || 0), p_notes: notes, p_scores: entered }))
      await onSaved()
    })
  }
  const draw = () => act.run(async () => {
    unwrap(await supabase.rpc('squares_draw', { p_pool: pool.id }))
    await onSaved()
  }, 'Numbers drawn')

  return (
    <Card title="Organizer">
      {!pool.top_digits && (
        <div className="mb-4 space-y-2">
          {confirm
            ? <><Notice tone="warn">This happens once and locks everyone else’s squares. {100 - pool.cells.length} squares are still empty.</Notice>
              <div className="flex gap-2"><Button disabled={act.busy} onClick={draw}>Draw the numbers now</Button><Button variant="ghost" onClick={() => setConfirm(false)}>Not yet</Button></div></>
            : <Button onClick={() => setConfirm(true)}>Draw numbers</Button>}
        </div>
      )}
      <form className="space-y-3" onSubmit={save}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Team across the top"><TextInput maxLength={30} value={top} onChange={(e) => setTop(e.target.value)} /></Field>
          <Field label="Team down the side"><TextInput maxLength={30} value={side} onChange={(e) => setSide(e.target.value)} /></Field>
        </div>
        <Field label="Squares per person" hint="0 is no limit"><NumInput min="0" max="100" step="1" value={max} onChange={setMax} /></Field>
        <Field label="Rules or notes everyone sees"><TextInput maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <div className="text-sm font-medium">Total score at the end of each period (top team, side team)</div>
        {QUARTERS.map(([k, label]) => (
          <div key={k} className="grid grid-cols-[1fr_5rem_5rem] items-center gap-2 text-sm">
            <span>{label}</span>
            {[0, 1].map((i) => <NumInput key={i} min="0" step="1" aria-label={`${label}, ${i ? side : top}`} value={scores[k][i]}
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
  const named = (team, stock) => (pool && team !== stock ? team : line)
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
      <h1 style={{ fontSize: 20, fontWeight: 700, textAlign: 'center' }}>{pool?.title ?? 'Super Bowl squares'}</h1>
      <p style={{ textAlign: 'center', fontSize: 13, margin: '4px 0' }}>Across: {named(pool?.team_top, 'AFC')} &nbsp; Down: {named(pool?.team_side, 'NFC')}</p>
      <table>
        <thead><tr><th />{TEN.map((c) => <th key={c}>{pool?.top_digits?.[c]}</th>)}</tr></thead>
        <tbody>{TEN.map((r) => <tr key={r}><th>{pool?.side_digits?.[r]}</th>{TEN.map((c) => <td key={c}>{byCell[r * 10 + c]}</td>)}</tr>)}</tbody>
      </table>
      <p style={{ fontSize: 12, marginTop: 8 }}>1st quarter: ________ &nbsp; Halftime: ________ &nbsp; 3rd quarter: ________ &nbsp; Final: ________</p>
      {pool?.notes && <p style={{ fontSize: 12 }}>{pool.notes}</p>}
    </div>,
    document.body,
  )
}
