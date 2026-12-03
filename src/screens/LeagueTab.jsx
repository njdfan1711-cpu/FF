import { Avatar, Badge, Card, Stack, useLeague } from '../ui'
import { rulesSummary } from '../lib/rules'

export default function LeagueTab() {
  const { league, teams, members } = useLeague()
  const roleOf = (userId) => members.find((m) => m.user_id === userId)?.role

  return (
    <Stack>
      <Card title="Teams" subtitle={`${teams.length} of ${league.num_teams} teams have joined`}>
        <ul className="divide-y divide-line">
          {teams.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-3 py-2.5">
              <div className="flex min-w-0 items-center gap-3">
                <Avatar url={t.owner?.avatar_url} name={t.owner?.display_name ?? ''} />
                <div className="min-w-0">
                  <div className="truncate font-medium">{t.name}</div>
                  <div className="truncate text-sm text-muted">{t.owner?.display_name}</div>
                </div>
              </div>
              {roleOf(t.owner_id) === 'commissioner' && <Badge tone="brand">Commissioner</Badge>}
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Keeper rules" subtitle="Set by your commissioner">
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          {rulesSummary(league).map((line) => <li key={line}>{line}</li>)}
        </ul>
        {league.keeper_deadline && (
          <p className="mt-3 text-sm text-muted">
            Keeper deadline: {new Date(league.keeper_deadline).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
          </p>
        )}
      </Card>
    </Stack>
  )
}
