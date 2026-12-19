import { useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Button, Card, Notice, useAction, useLeague } from '../ui'

/** Commissioner: paste the results of a draft that was held somewhere else, one player name per line, in pick order. */
export default function OfflineDraftEntry({ season, nextPick, onDone }) {
  const { league } = useLeague()
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  const act = useAction()

  const submit = () => act.run(async () => {
    const lines = text.split('\n')
    if (!lines.some((l) => l.trim())) throw new Error('Paste at least one player name.')
    const res = unwrap(await supabase.rpc('import_offline_draft', { p_league: league.id, p_season: season, p_names: lines }))
    if (res.error) {
      // the picks before the problem are saved; leave the rest in the box starting at the line to fix
      setText(lines.slice(res.line - 1).join('\n'))
      setProblem(`${res.applied} pick${res.applied === 1 ? '' : 's'} entered. Line ${res.line}: ${res.error} Fix that line and press Enter picks again.`)
    } else {
      setText('')
      setProblem('')
    }
    await onDone?.()
    return res
  }, 'Picks entered')

  return (
    <Card title="Enter the draft results" subtitle="This league's draft is held offline. Paste the picks in order, one player name per line, starting with the first pick that is still open.">
      <div className="space-y-3">
        {nextPick && <p className="text-sm text-muted">Next open pick: #{nextPick.overall}, round {nextPick.round}.</p>}
        <textarea
          aria-label="Player names, one per line"
          rows={8}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'Christian McCaffrey\nJustin Jefferson\nJa\u2019Marr Chase'}
          className="w-full rounded-lg border border-line bg-paper p-3 text-sm text-ink"
        />
        {problem && <Notice tone="warn">{problem}</Notice>}
        <ActionStatus error={act.error} done={act.done && !problem} />
        <Button disabled={act.busy || !text.trim()} onClick={submit}>Enter picks</Button>
        <p className="text-xs text-muted">Names have to match the player list exactly (capitals do not matter). You can also pick one at a time from Available players below, or click any made pick on the board to change it.</p>
      </div>
    </Card>
  )
}
