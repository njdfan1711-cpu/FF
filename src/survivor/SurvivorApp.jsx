import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { pingStats } from '../lib/refreshStats'
import TeamLogo from '../components/TeamLogo'
import { ActionStatus, Badge, Button, Card, Empty, Field, Notice, Select, Spinner, Stack, Tabs, TextInput, useAction } from '../ui'
import { clearInvite, savedInvite } from './invite'
import LeagueInvite from './LeagueInvite'
import Growth from './Growth'

export default function SurvivorApp({ session, hasLeagues, onFantasy, onLeague, onMock }) {
  const [pools, setPools] = useState(null)
  const [poolId, setPoolId] = useState('')
  const [tab, setTab] = useState(() => (savedInvite() ? 'new' : 'pool'))
  const [admin, setAdmin] = useState(false)
  const [error, setError] = useState('')

  const loadPools = useCallback(async (select) => {
    try {
      const rows = unwrap(await supabase.rpc('survivor_my_pools'))
      setPools(rows)
      setPoolId((cur) => select || cur || rows[0]?.id || '')
      setError('')
    } catch (e) { setError(e.message) }
  }, [])
  useEffect(() => { loadPools() }, [loadPools])
  useEffect(() => { supabase.rpc('is_platform_admin').then(({ data }) => setAdmin(!!data)) }, [])

  if (error && !pools) return <div className="mx-auto max-w-md space-y-3 p-6"><Notice tone="error">{error}</Notice><Button onClick={() => loadPools()}>Try again</Button></div>
  if (!pools) return <Spinner />

  const current = !pools.length && tab === 'pool' ? 'new' : tab
  const tabs = [
    ...(pools.length ? [{ id: 'pool', label: 'My pool' }] : []),
    { id: 'new', label: 'Start or join' },
    { id: 'account', label: 'Account' },
    ...(admin ? [{ id: 'growth', label: 'Growth' }] : []),
  ]

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-medium tracking-wide">Survivor</h1>
        <div className="flex gap-2">
          <Button variant="secondary" small onClick={() => { clearInvite(); onMock() }}>Mock draft</Button>
          <Button variant="secondary" small onClick={() => { clearInvite(); onFantasy() }}>{hasLeagues ? 'My fantasy leagues' : 'Fantasy leagues'}</Button>
        </div>
      </div>
      <Tabs tabs={tabs} value={current} onChange={setTab} />

      {current === 'pool' && (
        <>
          {pools.length > 1 && (
            <Select aria-label="Choose pool" value={poolId} onChange={(e) => setPoolId(e.target.value)}>
              {pools.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.season})</option>)}
            </Select>
          )}
          {poolId && <Pool key={poolId} poolId={poolId} userId={session.user.id} onLeague={onLeague} />}
        </>
      )}
      {current === 'new' && <StartOrJoin onDone={async (id) => { await loadPools(id); setTab('pool') }} />}
      {current === 'account' && <Account session={session} />}
      {current === 'growth' && <Growth />}
    </div>
  )
}

function StartOrJoin({ onDone }) {
  const [code, setCode] = useState(savedInvite)
  const [name, setName] = useState('')
  const join = useAction()
  const create = useAction()
  const submit = (act, fn, args) => (e) => {
    e.preventDefault()
    act.run(async () => {
      const id = unwrap(await supabase.rpc(fn, args))
      clearInvite()
      await onDone(id)
    }, '')
  }
  return (
    <Stack>
      <Card title="Join a pool" subtitle="Enter the code your organizer sent you.">
        <form className="space-y-3" onSubmit={submit(join, 'survivor_join', { p_code: code })}>
          <Field label="Pool code"><TextInput required value={code} onChange={(e) => setCode(e.target.value)} /></Field>
          <ActionStatus error={join.error} />
          <Button type="submit" disabled={join.busy}>{join.busy ? 'Joining…' : 'Join pool'}</Button>
        </form>
      </Card>
      <Card title="Start a pool" subtitle="Free. Pick one team to win each week and never the same team twice.">
        <form className="space-y-3" onSubmit={submit(create, 'survivor_create_pool', { p_name: name })}>
          <Field label="Pool name"><TextInput required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <ActionStatus error={create.error} />
          <Button type="submit" disabled={create.busy}>{create.busy ? 'Creating…' : 'Create pool'}</Button>
        </form>
      </Card>
    </Stack>
  )
}

function Pool({ poolId, userId, onLeague }) {
  const [pool, setPool] = useState(null)
  const [games, setGames] = useState([])
  const [week, setWeek] = useState(0)
  const [who, setWho] = useState(userId)
  const [copied, setCopied] = useState(false)
  const act = useAction()

  const load = useCallback(async () => {
    const view = unwrap(await supabase.rpc('survivor_pool_view', { p_pool: poolId }))
    const rows = unwrap(await supabase.from('nfl_games').select('*').eq('season', view.season).eq('season_type', 2)
      .gte('week', view.start_week).order('kickoff_time'))
    setPool(view)
    setGames(rows)
    // open on the first week that still has a game to finish
    setWeek((w) => w || (rows.find((g) => g.status !== 'post') ?? rows.at(-1))?.week || view.start_week)
  }, [poolId])

  const { run } = act
  useEffect(() => {
    run(load, '')
    const tick = () => { if (document.visibilityState === 'visible') { pingStats(); load().catch(() => {}) } }
    const iv = setInterval(tick, 60000)
    return () => clearInterval(iv)
  }, [load, run])

  if (!pool) return act.error ? <Notice tone="error">{act.error}</Notice> : <Spinner />

  const entry = pool.entries.find((e) => e.user_id === who) ?? pool.entries.find((e) => e.user_id === userId)
  const mine = entry.user_id === userId
  const pick = entry.picks.find((p) => p.week === week)
  const usedIn = Object.fromEntries(entry.picks.map((p) => [p.team, p.week]))
  const started = (g) => new Date(g.kickoff_time) <= new Date()
  const locked = !pool.is_organizer && (pick?.locked || entry.out_week != null)
  const weeks = [...new Set(games.map((g) => g.week))].sort((a, b) => a - b)
  const alive = pool.entries.filter((e) => e.out_week == null).length
  const link = `${window.location.origin}/?survivor=${pool.invite_code}`

  const choose = (team) => act.run(async () => {
    unwrap(await supabase.rpc('survivor_set_pick', { p_pool: poolId, p_week: week, p_team: team, p_user: entry.user_id }))
    await load()
  }, team ? 'Pick saved' : 'Pick cleared')

  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true) } catch { setCopied(false) }
  }

  return (
    <Stack>
      {!pool.started && (
        <Card title="Invite friends" subtitle={`Anyone can join until Week ${pool.start_week} kicks off.`}>
          <p className="mb-2 break-all text-sm">{link}</p>
          <Button small onClick={copy}>{copied ? 'Link copied' : 'Copy invite link'}</Button>
        </Card>
      )}

      <Card
        title={mine ? 'Your pick' : `Pick for ${entry.name}`}
        subtitle={entry.out_week != null ? `Eliminated in Week ${entry.out_week}` : 'Locks at kickoff. A loss, a tie or a missed week eliminates you.'}
      >
        {weeks.length === 0 ? <Empty>The NFL schedule has not been loaded yet. Check back soon.</Empty> : (
          <div className="space-y-3">
            {pool.is_organizer && (
              <Field label="Picking for" hint="As organizer you can see and fix any entrant's picks, including locked weeks.">
                <Select value={entry.user_id} onChange={(e) => setWho(e.target.value)}>
                  {pool.entries.map((e) => <option key={e.user_id} value={e.user_id}>{e.name}</option>)}
                </Select>
              </Field>
            )}
            <Select aria-label="Week" value={week} onChange={(e) => setWeek(Number(e.target.value))}>
              {weeks.map((w) => <option key={w} value={w}>Week {w}</option>)}
            </Select>
            <ul className="space-y-2">
              {games.filter((g) => g.week === week).map((g) => (
                <li key={g.id}>
                  <div className="mb-1 text-xs text-muted">
                    {started(g) ? g.status_detail || 'Started' : new Date(g.kickoff_time).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {[[g.away_abbr, g.away_score], [g.home_abbr, g.home_score]].map(([team, score]) => {
                      const chosen = pick?.team === team
                      const used = usedIn[team] && usedIn[team] !== week
                      return (
                        <button
                          key={team} type="button" aria-pressed={chosen}
                          disabled={act.busy || locked || used || (started(g) && !pool.is_organizer)}
                          onClick={() => choose(team)}
                          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm font-medium disabled:cursor-not-allowed ${
                            chosen ? 'border-brand bg-brand-soft' : 'border-line bg-paper disabled:opacity-50'}`}
                        >
                          <TeamLogo abbr={team} size={24} />
                          <span>{team}</span>
                          <span className="ml-auto text-xs text-muted">{used ? `Used W${usedIn[team]}` : g.status !== 'pre' ? score : ''}</span>
                        </button>
                      )
                    })}
                  </div>
                </li>
              ))}
            </ul>
            {pick && !locked && <Button variant="ghost" small onClick={() => choose(null)}>Clear Week {week} pick</Button>}
            <ActionStatus error={act.error} done={act.done} />
          </div>
        )}
      </Card>

      <Card title="Standings" subtitle={`${alive} of ${pool.entries.length} still alive. Other picks appear at kickoff.`}>
        <ul className="divide-y divide-line">
          {pool.entries.map((e) => (
            <li key={e.user_id} className="py-2.5">
              <div className="flex items-center justify-between gap-3">
                <span className="truncate font-medium">{e.name}</span>
                <Badge tone={e.out_week == null ? 'alive' : 'out'}>{e.out_week == null ? 'Alive' : `Out, Week ${e.out_week}`}</Badge>
              </div>
              {e.picks.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {e.picks.map((p) => (
                    <span key={p.week} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${
                      p.result === 'win' ? 'bg-alive-soft text-alive' : p.result === 'loss' ? 'bg-out-soft text-out' : 'bg-mist text-muted'}`}>
                      W{p.week} <TeamLogo abbr={p.team} size={14} /> {p.team}
                    </span>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <LeagueInvite pool={pool} onLeague={onLeague} />
    </Stack>
  )
}

function Account({ session }) {
  const [name, setName] = useState('')
  const act = useAction()
  useEffect(() => {
    supabase.from('profiles').select('display_name').eq('id', session.user.id).single().then(({ data }) => setName(data?.display_name ?? ''))
  }, [session.user.id])
  const save = (e) => {
    e.preventDefault()
    act.run(async () => {
      if (!name.trim()) throw new Error('Enter a name')
      unwrap(await supabase.from('profiles').update({ display_name: name.trim() }).eq('id', session.user.id))
    })
  }
  return (
    <Card title="Your account" subtitle={session.user.email}>
      <form className="space-y-3" onSubmit={save}>
        <Field label="Display name"><TextInput value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <ActionStatus error={act.error} done={act.done} />
        <div className="flex gap-2">
          <Button type="submit" disabled={act.busy}>Save name</Button>
          <Button variant="ghost" onClick={() => supabase.auth.signOut()}>Sign out</Button>
        </div>
      </form>
    </Card>
  )
}
