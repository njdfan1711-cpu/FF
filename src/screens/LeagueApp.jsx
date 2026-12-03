import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { Avatar, Badge, Button, LeagueContext, Notice, Select, Spinner, Tabs } from '../ui'
import LeagueTab from './LeagueTab'
import StandingsTab from './StandingsTab'
import PlayoffsTab from './PlayoffsTab'
import TeamTab from './TeamTab'
import MatchupTab from './MatchupTab'
import FreeAgentsTab from './FreeAgentsTab'
import TradesTab from './TradesTab'
import ProfileTab from './ProfileTab'
import DraftTab from './DraftTab'
import KeepersTab from './KeepersTab'
import CommissionerTools from '../commissioner/CommissionerTools'

export default function LeagueApp({ session, leagueId, memberships, onSwitch, onAddLeague }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [tab, setTab] = useState('league')

  const load = useCallback(async () => {
    try {
      const [league, teams, members] = await Promise.all([
        supabase.from('leagues').select('*').eq('id', leagueId).single(),
        supabase.from('teams').select('*, owner:profiles(display_name, avatar_url)').eq('league_id', leagueId).order('created_at'),
        supabase.from('league_members').select('user_id, role, profiles(display_name, avatar_url)').eq('league_id', leagueId),
      ])
      setData({ league: unwrap(league), teams: unwrap(teams), members: unwrap(members) })
      setError('')
    } catch (e) {
      setError(e.message)
    }
  }, [leagueId])

  useEffect(() => { load() }, [load])

  if (error && !data) {
    return (
      <div className="mx-auto max-w-md space-y-3 p-6">
        <Notice tone="error">{error}</Notice>
        <Button onClick={load}>Try again</Button>
      </div>
    )
  }
  if (!data) return <Spinner />

  const userId = session.user.id
  const myTeam = data.teams.find((t) => t.owner_id === userId) ?? null
  const isCommissioner = data.members.find((m) => m.user_id === userId)?.role === 'commissioner'

  const ctx = { session, userId, ...data, myTeam, isCommissioner, reload: load }

  const tabs = [
    { id: 'league', label: 'League' },
    { id: 'team', label: 'Team' },
    { id: 'matchup', label: 'Matchup' },
    { id: 'standings', label: 'Standings' },
    { id: 'playoffs', label: 'Playoffs' },
    { id: 'draft', label: 'Draft' },
    { id: 'keepers', label: 'Keepers' },
    { id: 'freeagents', label: 'Free agents' },
    { id: 'trades', label: 'Trades' },
    { id: 'profile', label: 'Profile' },
    ...(isCommissioner ? [{ id: 'commissioner', label: 'Commissioner tools' }] : []),
  ]
  const current = tabs.some((t) => t.id === tab) ? tab : 'league'

  return (
    <LeagueContext.Provider value={ctx}>
      <div className="mx-auto max-w-3xl p-4 sm:p-6">
        <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Avatar url={myTeam?.owner?.avatar_url} name={myTeam?.owner?.display_name ?? ''} size={44} />
            <div className="min-w-0">
            <h1 className="truncate font-display text-2xl font-medium tracking-wide">{data.league.name}</h1>
            <div className="mt-1 flex items-center gap-2 text-sm text-muted">
              <Badge tone="brand">{data.league.current_season} season</Badge>
              {myTeam && <span className="truncate">{myTeam.name}</span>}
            </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {memberships.length > 1 && (
              <Select
                aria-label="Switch league"
                value={leagueId}
                onChange={(e) => onSwitch(e.target.value)}
                className="!w-auto"
              >
                {memberships.map((m) => (
                  <option key={m.league_id} value={m.league_id}>{m.leagues.name}</option>
                ))}
              </Select>
            )}
            <Button variant="secondary" small onClick={onAddLeague}>Add league</Button>
            <Button variant="ghost" small onClick={() => supabase.auth.signOut()}>Sign out</Button>
          </div>
        </header>

        <Tabs tabs={tabs} value={current} onChange={setTab} className="mb-4" />

        {current === 'league' && <LeagueTab />}
        {current === 'team' && <TeamTab />}
        {current === 'matchup' && <MatchupTab />}
        {current === 'standings' && <StandingsTab />}
        {current === 'playoffs' && <PlayoffsTab />}
        {current === 'draft' && <DraftTab />}
        {current === 'keepers' && <KeepersTab />}
        {current === 'freeagents' && <FreeAgentsTab />}
        {current === 'trades' && <TradesTab />}
        {current === 'profile' && <ProfileTab />}
        {current === 'commissioner' && <CommissionerTools />}
      </div>
    </LeagueContext.Provider>
  )
}
