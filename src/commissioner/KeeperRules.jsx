import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import {
  ActionStatus, Badge, Button, Card, Empty, Field, NumInput, Notice, Stack, TextInput, Toggle, useAction, useLeague,
} from '../ui'
import { costTable, ordinal, rulesSummary, toLocalInput, toNum } from '../lib/rules'

export default function KeeperRules() {
  const { league, teams, reload } = useLeague()
  const [enabled, setEnabled] = useState(league.keepers_enabled)
  const [maxKeepers, setMaxKeepers] = useState(String(league.max_keepers))
  const [minRound, setMinRound] = useState(String(league.min_keeper_draft_round))
  const [limitYears, setLimitYears] = useState(league.max_keeper_years != null)
  const [maxYears, setMaxYears] = useState(String(league.max_keeper_years ?? 2))
  const [esc, setEsc] = useState(String(league.keeper_round_escalation))
  const [faRound, setFaRound] = useState(String(league.undrafted_keeper_round))
  const [allowSame, setAllowSame] = useState(league.allow_same_round_keepers)
  const [deadline, setDeadline] = useState(toLocalInput(league.keeper_deadline))
  const save = useAction()

  // what the rules would look like if saved right now
  const preview = {
    ...league,
    keepers_enabled: enabled,
    max_keepers: toNum(maxKeepers, 0),
    min_keeper_draft_round: toNum(minRound, 1),
    max_keeper_years: limitYears ? toNum(maxYears, 1) : null,
    keeper_round_escalation: toNum(esc, 0),
    undrafted_keeper_round: toNum(faRound, league.draft_rounds),
    allow_same_round_keepers: allowSame,
  }
  const table = costTable(preview)

  const submit = (e) => {
    e.preventDefault()
    save.run(async () => {
      const ints = [['Max keepers', maxKeepers, 0], ['Earliest draft round', minRound, 1], ['Rounds earlier per keep', esc, 0], ['Free agent cost round', faRound, 1]]
      for (const [label, v, min] of ints) {
        const x = toNum(v)
        if (x === null || !Number.isInteger(x) || x < min) throw new Error(`${label} must be a whole number of at least ${min}.`)
      }
      if (limitYears && (!Number.isInteger(toNum(maxYears)) || toNum(maxYears) < 1)) {
        throw new Error('Times a player can be kept must be at least 1.')
      }
      if (toNum(faRound) > league.draft_rounds) {
        throw new Error(`Free agent cost can't be later than round ${league.draft_rounds}, the last round of your draft.`)
      }
      unwrap(await supabase.from('leagues').update({
        keepers_enabled: enabled,
        max_keepers: preview.max_keepers,
        min_keeper_draft_round: preview.min_keeper_draft_round,
        max_keeper_years: preview.max_keeper_years,
        keeper_round_escalation: preview.keeper_round_escalation,
        undrafted_keeper_round: preview.undrafted_keeper_round,
        allow_same_round_keepers: allowSame,
        keeper_deadline: deadline ? new Date(deadline).toISOString() : null,
      }).eq('id', league.id))
      await reload()
    })
  }

  return (
    <Stack>
      <Card title="Keeper rules">
        <form onSubmit={submit} className="space-y-4">
          <Toggle checked={enabled} onChange={setEnabled} label="Keepers enabled" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Keepers per team"><NumInput step="1" min="0" value={maxKeepers} onChange={setMaxKeepers} /></Field>
            <Field label="Earliest draft round that can be kept" hint="Players drafted before this round can't be kept. Use 1 for no restriction.">
              <NumInput step="1" min="1" value={minRound} onChange={setMinRound} />
            </Field>
            <Field label="Rounds earlier per keep" hint="1st keep costs this many rounds earlier than drafted, 2nd keep twice that, and so on. Use 0 for same round.">
              <NumInput step="1" min="0" value={esc} onChange={setEsc} />
            </Field>
            <Field label="Free agent pickup costs round" hint="Flat cost for players who were never drafted.">
              <NumInput step="1" min="1" value={faRound} onChange={setFaRound} />
            </Field>
          </div>
          <Toggle
            checked={limitYears}
            onChange={setLimitYears}
            label="Limit how many times a player can be kept"
            hint="Doesn't count the year he was drafted."
          />
          {limitYears && (
            <Field label="Times a player can be kept"><NumInput step="1" min="1" value={maxYears} onChange={setMaxYears} /></Field>
          )}
          <Toggle
            checked={allowSame}
            onChange={setAllowSame}
            label="Allow two keepers that cost the same round"
            hint="Off means a team can only keep one free agent, since they all cost the same round."
          />
          <Field label="Keeper deadline" hint="Owners are locked out after this. You aren't. Leave blank for no deadline.">
            <TextInput type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
          </Field>
          <ActionStatus error={save.error} done={save.done} />
          <Button type="submit" disabled={save.busy}>{save.busy ? 'Saving…' : 'Save keeper rules'}</Button>
        </form>
      </Card>

      <Card title="How this plays out" subtitle="Updates as you type, before you save.">
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          {rulesSummary(preview).map((line) => <li key={line}>{line}</li>)}
        </ul>
        {enabled && table.rows.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line text-muted">
                  <th className="py-2 pr-4 font-medium">Drafted in round</th>
                  {Array.from({ length: table.keeps }, (_, i) => (
                    <th key={i} className="py-2 pr-4 font-medium">{ordinal(i + 1)} keep costs</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((r) => (
                  <tr key={r.round} className="border-b border-line/60 last:border-0">
                    <td className="py-1.5 pr-4">{r.round}</td>
                    {r.costs.map((c, i) => (
                      <td key={i} className="py-1.5 pr-4">{c === null ? <span className="text-muted">not allowed</span> : `Round ${c}`}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <SelectionWindow league={league} teams={teams} reload={reload} />
    </Stack>
  )
}

function SelectionWindow({ league, teams, reload }) {
  const season = league.current_season + 1
  const [sels, setSels] = useState(null)
  const toggle = useAction()
  const finalize = useAction()

  const load = useCallback(async () => {
    try {
      setSels(unwrap(await supabase.from('keeper_selections')
        .select('id, team_id, keeper_round, players(full_name)')
        .eq('league_id', league.id).eq('season', season).order('keeper_round')))
    } catch (e) {
      toggle.setError(e.message)
      setSels([])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [league.id, season])

  useEffect(() => { load() }, [load])

  const setOpen = (open) => toggle.run(async () => {
    unwrap(await supabase.from('leagues').update({ keeper_selection_open: open }).eq('id', league.id))
    await reload()
  }, open ? 'Owners can now pick keepers.' : 'Keeper selection is closed.')

  const doFinalize = () => {
    const msg = `Finalize ${season} keepers?\n\nEvery player who was NOT selected as a keeper is released, kept players' keeper counts go up by one, and the league moves to the ${season} season. This can't be undone.`
    if (!window.confirm(msg)) return
    finalize.run(async () => {
      const n = unwrap(await supabase.rpc('finalize_keepers', { p_league: league.id, p_season: season }))
      await reload()
      await load()
      return n
    }, `Keepers finalized. The league is now in the ${season} season.`)
  }

  const countFor = (teamId) => (sels ?? []).filter((s) => s.team_id === teamId)

  return (
    <Card
      title={`Keeper selection for ${season}`}
      subtitle="Open it when the season ends, finalize it once everyone has chosen."
      action={<Badge tone={league.keeper_selection_open ? 'alive' : 'neutral'}>{league.keeper_selection_open ? 'Open' : 'Closed'}</Badge>}
    >
      <div className="flex flex-wrap gap-2">
        {league.keeper_selection_open
          ? <Button variant="secondary" small onClick={() => setOpen(false)} disabled={toggle.busy}>Close selection</Button>
          : <Button small onClick={() => setOpen(true)} disabled={toggle.busy || !league.keepers_enabled}>Open selection</Button>}
      </div>
      <div className="mt-3"><ActionStatus error={toggle.error} done={toggle.done} /></div>

      <div className="mt-4">
        {sels === null ? <p className="text-sm text-muted">Loading…</p> : (
          <ul className="divide-y divide-line">
            {teams.map((t) => {
              const mine = countFor(t.id)
              return (
                <li key={t.id} className="py-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium">{t.name}</span>
                    <Badge tone={mine.length > 0 ? 'brand' : 'neutral'}>{mine.length} of {league.max_keepers}</Badge>
                  </div>
                  {mine.length > 0 && (
                    <div className="mt-0.5 text-sm text-muted">
                      {mine.map((s) => `${s.players?.full_name} (round ${s.keeper_round})`).join(', ')}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {sels !== null && sels.length === 0 && <div className="mt-2"><Empty>No keepers selected yet.</Empty></div>}
      </div>

      <div className="mt-4 space-y-3 border-t border-line pt-4">
        <Notice tone="warn">Finalizing releases everyone who wasn't kept and starts the {season} season. Do it once, after the deadline.</Notice>
        <ActionStatus error={finalize.error} done={finalize.done} />
        <Button variant="danger" onClick={doFinalize} disabled={finalize.busy}>
          {finalize.busy ? 'Finalizing…' : `Finalize ${season} keepers`}
        </Button>
      </div>
    </Card>
  )
}
