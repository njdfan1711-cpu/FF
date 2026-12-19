import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, NumInput, Notice, SectionHeading, Stack, useAction, useLeague } from '../ui'
import {
  DEFAULT_PA_TIERS, DEFAULT_SCORING, IDP_STARTER_VALUES, SAMPLE_GAMES, SCORING_GROUPS, SCORING_NUMERIC_KEYS, calcPoints, toNum,
} from '../lib/rules'

const TOP = 9999 // the "anything higher" row

const toRows = (tiers) => (tiers ?? []).map((t) => ({ max: String(t.max), pts: String(t.pts) }))

export default function ScoringEditor() {
  const { league, reload } = useLeague()
  const start = { ...DEFAULT_SCORING, ...league.scoring_settings }
  const [vals, setVals] = useState(() =>
    Object.fromEntries(SCORING_NUMERIC_KEYS.map((k) => [k, String(start[k])])))
  const [pa, setPa] = useState(() => toRows(start.def_pa_tiers))
  const [ya, setYa] = useState(() => toRows(start.def_ya_tiers))
  const act = useAction()

  const set = (k, v) => setVals((p) => ({ ...p, [k]: v }))
  const parsed = Object.fromEntries(SCORING_NUMERIC_KEYS.map((k) => [k, toNum(vals[k], DEFAULT_SCORING[k])]))
  const parseTiers = (rows) => rows.map((r) => ({ max: toNum(r.max, 0), pts: toNum(r.pts, 0) }))

  const save = () => act.run(async () => {
    for (const k of SCORING_NUMERIC_KEYS) {
      if (toNum(vals[k]) === null) throw new Error('Every scoring box needs a number (use 0 for "no points").')
    }
    for (const [label, rows] of [['Points allowed', pa], ['Yards allowed', ya]]) {
      let prev = -1
      for (const r of rows) {
        const m = toNum(r.max)
        if (m === null || toNum(r.pts) === null) throw new Error(`${label}: every tier needs numbers.`)
        if (m <= prev) throw new Error(`${label}: each tier must end higher than the one before it.`)
        prev = m
      }
      if (rows.length > 0 && toNum(rows[rows.length - 1].max) !== TOP) {
        throw new Error(`${label}: the last tier must be the "anything higher" row.`)
      }
    }
    const next = { ...league.scoring_settings, ...parsed, def_pa_tiers: parseTiers(pa), def_ya_tiers: parseTiers(ya) }
    unwrap(await supabase.from('leagues').update({ scoring_settings: next }).eq('id', league.id))
    await reload()
  }, 'Scoring saved. Every score, past and present, now uses these values.')

  const preview = { ...parsed, def_pa_tiers: parseTiers(pa), def_ya_tiers: parseTiers(ya) }

  return (
    <Stack>
      <Card title="Scoring" subtitle="Points per stat. Every box accepts decimals, such as 0.04 per passing yard. Scores are calculated live from raw stats, so changes apply to every week at once.">
        <div className="space-y-5">
          {SCORING_GROUPS.filter((g) => !g.idp || league.idp_enabled).map((g) => (
            <div key={g.title}>
              <SectionHeading>{g.title}</SectionHeading>
              {g.idp && (
                <div className="mb-3 flex flex-wrap items-center gap-3">
                  <Button small variant="secondary" onClick={() => setVals((p) => ({ ...p, ...Object.fromEntries(Object.entries(IDP_STARTER_VALUES).map(([k, v]) => [k, String(v)])) }))}>Fill in IDP starter values</Button>
                  <span className="text-xs text-muted">Every IDP value is 0 until you set it. Review the numbers, then Save.</span>
                </div>
              )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {g.fields.map((f) => {
                  const v = parsed[f.key]
                  let hint
                  if (f.perYard && v > 0) hint = `1 point per ${Math.round((1 / v) * 100) / 100} yards`
                  if (f.key === 'rec') {
                    hint = v === 0 ? 'No points for catches (standard)'
                      : v === 0.5 ? '0.5 points per reception (half PPR)'
                      : v === 1 ? '1 point per reception (full PPR)'
                      : `${v} points per reception`
                  }
                  if (f.key === 'rush_att') {
                    hint = v === 0 ? 'No points for carries'
                      : `${v} point${v === 1 ? '' : 's'} per carry${v > 0 && v < 1 ? ` (1 point per ${+(1 / v).toFixed(2)} carries)` : ''}`
                  }
                  if (f.key === 'pass_sack') hint = 'Use a negative number to take points away, such as -1. 0 means sacks don\'t count.'
                  if (f.fgYard && v > 0) {
                    hint = `A 47-yard field goal scores ${Math.round((parsed.fg + 47 * v) * 100) / 100} points`
                  }
                  return (
                    <Field key={f.key} label={f.label} hint={hint}>
                      <NumInput value={vals[f.key]} onChange={(x) => set(f.key, x)} />
                    </Field>
                  )
                })}
              </div>
              {g.title === 'Kicking' && (
                <p className="mt-2 text-xs text-muted">
                  For 0.1 points per yard (a 47-yard kick is 4.7), set the flat value to 0 and the per-yard value to 0.1.
                </p>
              )}
            </div>
          ))}

          <TierEditor
            title="Points allowed (team defense)"
            unit="points allowed"
            rows={pa}
            setRows={setPa}
            onReset={() => setPa(toRows(DEFAULT_PA_TIERS))}
          />
          <TierEditor
            title="Yards allowed (team defense, optional)"
            unit="yards allowed"
            rows={ya}
            setRows={setYa}
            optional
          />
        </div>

        <div className="mt-5 space-y-3">
          <ActionStatus error={act.error} done={act.done} />
          <Button onClick={save} disabled={act.busy}>{act.busy ? 'Saving…' : 'Save scoring'}</Button>
        </div>
      </Card>

      <Card title="Check your numbers" subtitle="Sample stat lines scored with the values above, before you save.">
        <ul className="divide-y divide-line text-sm">
          {SAMPLE_GAMES.filter((g) => !g.idp || league.idp_enabled).map((g) => (
            <li key={g.name} className="flex items-center justify-between gap-3 py-2.5">
              <span>{g.name}</span>
              <span className="font-display text-lg font-medium text-brand-dark">{calcPoints(g.s, preview).toFixed(2)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-muted">
          Team defense counts the opponent's offensive points only (their defensive and special teams scores, and safeties, are not charged to your defense).
        </p>
      </Card>
    </Stack>
  )
}

function TierEditor({ title, unit, rows, setRows, optional = false, onReset }) {
  const update = (i, key, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [key]: v } : r)))
  const remove = (i) => setRows(rows.filter((_, j) => j !== i))
  const add = () => {
    const body = rows.slice(0, -1)
    const prev = body.length ? toNum(body[body.length - 1].max, 0) : -1
    const top = rows.length ? rows[rows.length - 1] : { max: String(TOP), pts: '0' }
    setRows([...body, { max: String(prev + 7), pts: '0' }, top])
  }

  if (rows.length === 0) {
    return (
      <div>
        <SectionHeading>{title}</SectionHeading>
        <p className="mb-2 text-sm text-muted">Not used.</p>
        {optional && (
          <Button
            variant="secondary"
            small
            onClick={() => setRows([{ max: '299', pts: '5' }, { max: '399', pts: '2' }, { max: String(TOP), pts: '0' }])}
          >
            Score yards allowed
          </Button>
        )}
      </div>
    )
  }

  let prev = -1
  return (
    <div>
      <SectionHeading>{title}</SectionHeading>
      <ul className="space-y-2">
        {rows.map((r, i) => {
          const last = i === rows.length - 1
          const from = prev + 1
          prev = toNum(r.max, prev)
          return (
            <li key={i} className="flex flex-wrap items-end gap-2">
              <div className="w-44 text-sm">
                {last ? (
                  <span>{from} {unit} or more</span>
                ) : (
                  <Field label={`Up to (${unit})`}>
                    <NumInput step="1" value={r.max} onChange={(v) => update(i, 'max', v)} />
                  </Field>
                )}
              </div>
              <div className="w-28">
                <Field label="Points"><NumInput value={r.pts} onChange={(v) => update(i, 'pts', v)} /></Field>
              </div>
              {!last && rows.length > 2 && (
                <Button variant="ghost" small aria-label="Remove this tier" onClick={() => remove(i)}><Trash2 size={16} /></Button>
              )}
            </li>
          )
        })}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" small onClick={add}>Add a tier</Button>
        {onReset && <Button variant="ghost" small onClick={onReset}>Reset to standard tiers</Button>}
        {optional && <Button variant="ghost" small onClick={() => setRows([])}>Stop scoring yards allowed</Button>}
      </div>
      {optional && <Notice tone="info">Yards allowed comes from the opponent's total yards.</Notice>}
    </div>
  )
}
