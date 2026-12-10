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

      {league.dynasty_enabled ? (
        <Card title="Dynasty rules" subtitle="Set by your commissioner">
          <ul className="list-disc space-y-1.5 pl-5 text-sm">
            <li>Salary cap: {league.dynasty_cap}.</li>
            <li>Draft picks are priced by round. Pickups cost the winning bid, or 1 without a bid.</li>
            <li>Choose a contract of 1 to {league.dynasty_max_years} seasons within a week of signing (or before Week 1).</li>
            <li>Dropping a player leaves {league.dynasty_dead_pct}% of his salary as dead money in each season left.</li>
            <li>Expiring players can be extended with a {league.dynasty_raise_pct}% raise; otherwise they return to the pool.</li>
          </ul>
        </Card>
      ) : league.once_enabled ? (
        <Card title="Start ’em once rules" subtitle="Set by your commissioner">
          <ul className="list-disc space-y-1.5 pl-5 text-sm">
            <li>No draft. Fill your starting slots each week with any players.</li>
            <li>You can use each player only once all season, playoffs included.</li>
            <li>A pick locks at the player’s kickoff and stays hidden from others until then.</li>
            <li>{league.guillotine_enabled ? 'Guillotine: the lowest score each week is cut.'
              : league.once_head_to_head ? 'Head-to-head matchups, then playoffs in Weeks 15–17.'
              : `Season points through Week ${league.regular_season_weeks}, then playoffs in Weeks 15–17.`}</li>
          </ul>
        </Card>
      ) : (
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
      )}
    </Stack>
  )
}
