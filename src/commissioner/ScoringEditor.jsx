import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, NumInput, Stack, useAction, useLeague } from '../ui'
import { DEFAULT_SCORING, SAMPLE_GAMES, SCORING_GROUPS, calcPoints, toNum } from '../lib/rules'

const PRESETS = [
  { label: 'Standard', rec: 0 },
  { label: 'Half PPR', rec: 0.5 },
  { label: 'Full PPR', rec: 1 },
]

export default function ScoringEditor() {
  const { league, reload } = useLeague()
  const start = { ...DEFAULT_SCORING, ...league.scoring_settings }
  const [vals, setVals] = useState(() => Object.fromEntries(Object.entries(start).map(([k, v]) => [k, String(v)])))
  const act = useAction()

  const set = (k, v) => setVals((p) => ({ ...p, [k]: v }))
  const parsed = Object.fromEntries(Object.keys(DEFAULT_SCORING).map((k) => [k, toNum(vals[k], DEFAULT_SCORING[k])]))

  const save = () => act.run(async () => {
    for (const k of Object.keys(DEFAULT_SCORING)) {
      if (toNum(vals[k]) === null) throw new Error('Every scoring box needs a number (use 0 for "no points").')
    }
    const next = { ...league.scoring_settings, ...parsed }
    unwrap(await supabase.from('leagues').update({ scoring_settings: next }).eq('id', league.id))
    await reload()
  }, 'Scoring saved. Every score, past and present, now uses these values.')

  return (
    <Stack>
      <Card title="Scoring" subtitle="Points per stat. Scores are calculated live from raw stats, so changes apply to every week at once.">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted">Reception value:</span>
          {PRESETS.map((p) => (
            <Button key={p.label} variant={parsed.rec === p.rec ? 'primary' : 'secondary'} small onClick={() => set('rec', String(p.rec))}>
              {p.label}
            </Button>
          ))}
        </div>

        <div className="space-y-5">
          {SCORING_GROUPS.map((g) => (
            <div key={g.title}>
              <h3 className="mb-2 font-display text-base font-medium tracking-wide">{g.title}</h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {g.fields.map((f) => {
                  const v = parsed[f.key]
                  return (
                    <Field
                      key={f.key}
                      label={f.label}
                      hint={f.perYard && v > 0 ? `1 point per ${Math.round((1 / v) * 100) / 100} yards` : undefined}
                    >
                      <NumInput value={vals[f.key]} onChange={(x) => set(f.key, x)} />
                    </Field>
                  )
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-5 space-y-3">
          <ActionStatus error={act.error} done={act.done} />
          <Button onClick={save} disabled={act.busy}>{act.busy ? 'Saving…' : 'Save scoring'}</Button>
        </div>
      </Card>

      <Card title="Check your numbers" subtitle="Sample stat lines scored with the values above, before you save.">
        <ul className="divide-y divide-line text-sm">
          {SAMPLE_GAMES.map((g) => (
            <li key={g.name} className="flex items-center justify-between gap-3 py-2.5">
              <span>{g.name}</span>
              <span className="font-display text-lg font-medium text-brand-dark">{calcPoints(g.s, parsed).toFixed(2)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-muted">Team defense and field goal distance scoring aren't supported yet.</p>
      </Card>
    </Stack>
  )
}
