import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { Avatar, Badge, Button, LeagueContext, Notice, Select, Spinner, Tabs } from '../ui'
import LeagueTab from './LeagueTab'
import StandingsTab from './StandingsTab'
import PlayoffsTab from './PlayoffsTab'
import TeamTab from './TeamTab'
import PicksTab from './PicksTab'
import Scoreboard from './Scoreboard'
import ContractsTab from './ContractsTab'
import MatchupTab from './MatchupTab'
import PlayersTab from './PlayersTab'
import TradesTab from './TradesTab'
import ProfileTab from './ProfileTab'
import DraftTab from './DraftTab'
import KeepersTab from './KeepersTab'
import CommissionerTools from '../commissioner/CommissionerTools'
import GuillotineTab from './GuillotineTab'
import { TradeBanner, TradePopup } from '../components/TradeAlerts'
import { tradeWindowText } from '../lib/rules'
import IosInstallHint from '../components/IosInstallHint'
import { pingStats } from '../lib/refreshStats'
import { loadBilling } from '../lib/billing'
import { useServiceStatus } from '../lib/useServiceStatus'

export default function LeagueApp({ session, leagueId, memberships, onSwitch, onAddLeague, onSurvivor, onMock, onGolf }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [tab, setTab] = useState('league')
  const [alerts, setAlerts] = useState([])
  const [guillotine, setGuillotine] = useState(null)   // summary for guillotine leagues (alive count, my cut week, pending tie...)
  const [commishStart, setCommishStart] = useState(null)
  const serviceStatus = useServiceStatus()
  const [billing, setBilling] = useState(null)   // free / paid / price summary from database file 31 (null if that file has not been run)
  const [justPaid, setJustPaid] = useState(() => new URLSearchParams(window.location.search).get('upgraded') === '1')

  // each tab change goes into history, so Android's back button returns to the previous tab instead of closing the app
  const openTab = useCallback((next) => {
    if (window.history.state?.tab !== next) window.history.pushState({ tab: next }, '')
    setTab(next)
  }, [])
  useEffect(() => {
    window.history.replaceState({ tab: 'league' }, '')
    const onBack = (e) => setTab(e.state?.tab ?? 'league')
    window.addEventListener('popstate', onBack)
    return () => window.removeEventListener('popstate', onBack)
  }, [])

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

  const reloadBilling = useCallback(async () => { setBilling(await loadBilling(leagueId)) }, [leagueId])
  useEffect(() => { reloadBilling() }, [reloadBilling])

  // Back from Stripe: the payment is confirmed by Stripe's server message, which can take a few seconds. Check until the league unlocks.
  useEffect(() => {
    if (!justPaid) return
    window.history.replaceState(window.history.state, '', window.location.pathname)
    let tries = 0
    const iv = setInterval(async () => {
      tries += 1
      const b = await loadBilling(leagueId)
      setBilling(b)
      if (b?.active || tries >= 20) { clearInterval(iv); setJustPaid(false) }
    }, 3000)
    return () => clearInterval(iv)
  }, [justPaid, leagueId])

  // Trades waiting on me (also expires any trade that ran out of time). Checked every minute and when the tab comes back into view.
  const loadAlerts = useCallback(async () => {
    const { data, error } = await supabase.rpc('my_trade_alerts', { p_league: leagueId })
    if (!error) setAlerts(data ?? [])
  }, [leagueId])
  useEffect(() => {
    loadAlerts()
    const iv = setInterval(loadAlerts, 60000)
    const onVis = () => { if (document.visibilityState === 'visible') loadAlerts() }
    document.addEventListener('visibilitychange', onVis)
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onVis) }
  }, [loadAlerts])

  const loadGuillotine = useCallback(async () => {
    const { data, error } = await supabase.rpc('guillotine_status', { p_league: leagueId })
    if (!error) setGuillotine(data?.enabled ? data : null)
  }, [leagueId])
  useEffect(() => {
    loadGuillotine()
    const iv = setInterval(loadGuillotine, 60000)
    return () => clearInterval(iv)
  }, [loadGuillotine])

  // Keeps NFL scores fresh while the site is open, in case the background job is not running
  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') pingStats() }
    tick()
    const iv = setInterval(tick, 60000)
    return () => clearInterval(iv)
  }, [])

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

  const ctx = { session, userId, ...data, myTeam, isCommissioner, guillotine, billing, reloadBilling, refreshGuillotine: loadGuillotine, reload: load, refreshAlerts: loadAlerts }

  const once = !!data.league.once_enabled // Start 'em once: no draft, rosters, bids or trades
  const scoreboard = once && !data.league.once_head_to_head // every entry's score instead of matchups
  const tabs = [
    { id: 'league', label: 'League' },
    { id: 'team', label: once ? 'Picks' : 'Team' },
    ...(data.league.guillotine_enabled
      ? [...(scoreboard ? [{ id: 'matchup', label: 'Scoreboard' }] : []), { id: 'guillotine', label: 'Guillotine' }]
      : [{ id: 'matchup', label: scoreboard ? 'Scoreboard' : 'Matchup' }, { id: 'standings', label: 'Standings' }, { id: 'playoffs', label: 'Playoffs' }]),
    ...(once ? [] : [
      { id: 'draft', label: 'Draft' },
      data.league.dynasty_enabled ? { id: 'contracts', label: 'Contracts' } : { id: 'keepers', label: 'Keepers' },
      { id: 'players', label: 'Players' },
      { id: 'trades', label: 'Trades' },
    ]),
    { id: 'profile', label: 'Profile' },
    ...(isCommissioner ? [{ id: 'commissioner', label: 'Commissioner tools' }] : []),
  ]
  const current = tabs.some((t) => t.id === tab) ? tab : 'league'

  return (
    <LeagueContext.Provider value={ctx}>
      <div className="app-shell mx-auto max-w-3xl p-4 sm:p-6">
        <div className="app-top">
        {/* the league header (name, season, switch league, sign out) only appears on the League tab; on every other tab the nav bar is the top of the page */}
        {current === 'league' && (
        <header className="app-header mb-4 flex flex-wrap items-center justify-between gap-3">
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
          <div className="flex flex-wrap items-center gap-2">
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
            <Button variant="secondary" small onClick={onSurvivor}>Survivor</Button>
            <Button variant="secondary" small onClick={onMock}>Mock draft</Button>
            <Button variant="secondary" small onClick={onGolf}>Golf</Button>
            <Button variant="secondary" small onClick={onAddLeague}>Add league</Button>
            <Button variant="ghost" small onClick={() => supabase.auth.signOut()}>Sign out</Button>
          </div>
        </header>
        )}

        <Tabs tabs={tabs} value={current} onChange={openTab} className="main-tabs mb-4" />

        {['delayed', 'down'].includes(serviceStatus?.liveStats?.state) && (
          <div className="mb-4">
            <Notice tone="warn">
              {serviceStatus.liveStats.state === 'down'
                ? 'Live stats are not updating right now. Scores may be behind until the feed recovers. Nothing is lost and everything catches up on its own.'
                : 'Live stats are running a few minutes behind. Scores will catch up on their own.'}
            </Notice>
          </div>
        )}
        {justPaid && <div className="mb-4"><Notice tone="info">Payment received. Upgrading your league, this takes a few seconds…</Notice></div>}
        {!justPaid && billing && !billing.active && (
          <div className="mb-4 space-y-2">
            <Notice tone="warn">
              {isCommissioner
                ? `This league needs an upgrade for the ${billing.season} season before the schedule can be built. Drafting and setup are still free.`
                : 'Your commissioner needs to upgrade this league before the season can start. You can still draft and set up your team.'}
            </Notice>
            {isCommissioner && <Button small onClick={() => openTab('commissioner')}>Open Commissioner tools, then Upgrade</Button>}
          </div>
        )}
        </div>

        {isCommissioner && guillotine?.pending === 'tie' && current !== 'commissioner' && (
          <div role="status" className="ff-bleed mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gold/40 bg-gold-soft px-3 py-2.5 text-sm text-gold">
            <div><div className="font-semibold">A guillotine tie needs your decision</div><div>Week {guillotine.pending_week}: teams are tied for the cut and nothing else can settle it.</div></div>
            <Button small onClick={() => { setCommishStart('guillotine'); openTab('commissioner') }}>Decide now</Button>
          </div>
        )}
        {current === 'league' && <IosInstallHint />}
        {current !== 'trades' && <TradeBanner alerts={alerts} onReview={() => openTab('trades')} />}
        <TradePopup alerts={alerts} userId={userId} onReview={() => openTab('trades')} windowText={tradeWindowText(data.league.trade_expiry_hours)} />

        {current === 'league' && <LeagueTab />}
        {current === 'team' && (once ? <PicksTab /> : <TeamTab />)}
        {current === 'guillotine' && <GuillotineTab />}
        {current === 'matchup' && (scoreboard ? <Scoreboard /> : <MatchupTab />)}
        {current === 'standings' && <StandingsTab />}
        {current === 'playoffs' && <PlayoffsTab />}
        {current === 'draft' && <DraftTab />}
        {current === 'keepers' && <KeepersTab />}
        {current === 'contracts' && <ContractsTab />}
        {current === 'players' && <PlayersTab />}
        {current === 'trades' && <TradesTab />}
        {current === 'profile' && <ProfileTab />}
        {current === 'commissioner' && <CommissionerTools initial={commishStart} />}
      </div>
    </LeagueContext.Provider>
  )
}
