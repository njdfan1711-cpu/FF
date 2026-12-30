import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from './lib/supabase'
import AuthScreen from './screens/AuthScreen'
import LeagueGate from './screens/LeagueGate'
import LeagueApp from './screens/LeagueApp'
import { Button, Notice, Spinner } from './ui'
import { ThemeFooter, ThemeProvider } from './lib/theme'
import SurvivorApp from './survivor/SurvivorApp'
import MockDraft from './mock/MockDraft'
import Squares from './components/Squares'
import GolfApp from './golf/GolfApp'
import { captureInvite, savedInvite } from './survivor/invite'

captureInvite()

const readView = () => {
  if (savedInvite()) return 'survivor'
  try { return localStorage.getItem('ff_view') || 'fantasy' } catch { return 'fantasy' }
}

export default function App() {
  return (
    <ThemeProvider>
      <AppScreens />
      <ThemeFooter />
    </ThemeProvider>
  )
}

function AppScreens() {
  const [session, setSession] = useState(undefined) // undefined = still checking

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session ?? null))
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s ?? null))
    return () => data.subscription.unsubscribe()
  }, [])

  if (session === undefined) return <Spinner />
  if (!session) return <AuthScreen />
  return <Authed key={session.user.id} session={session} />
}

const readSaved = () => {
  try { return localStorage.getItem('ff_league') || '' } catch { return '' }
}
const saveActive = (id) => {
  try { localStorage.setItem('ff_league', id) } catch { /* private mode: fine */ }
}

function Authed({ session }) {
  const [memberships, setMemberships] = useState(null)
  const [activeId, setActiveId] = useState(readSaved)
  const [gate, setGate] = useState(false)
  const [error, setError] = useState('')
  const [view, setView] = useState(readView)
  const [squaresStart, setSquaresStart] = useState({ pool: '', tab: '', n: 0 })
  const [survivorStart, setSurvivorStart] = useState({ pool: '', tab: '', n: 0 }) // which pool or tab the picker asked for
  const showView = (next) => {
    try {
      localStorage.setItem('ff_view', next)
      if (next !== 'golf') localStorage.setItem('ff_football', next)
    } catch { /* private mode: fine */ }
    setView(next)
  }

  const load = useCallback(async () => {
    setError('')
    try {
      const rows = unwrap(
        await supabase
          .from('league_members')
          .select('league_id, role, leagues(id, name, current_season)')
          .eq('user_id', session.user.id),
      )
      setMemberships(rows)
    } catch (e) {
      setError(e.message)
    }
  }, [session.user.id])

  useEffect(() => { load() }, [load])

  if (error) {
    return (
      <div className="mx-auto max-w-md space-y-3 p-6">
        <Notice tone="error">{error}</Notice>
        <Button onClick={load}>Try again</Button>
      </div>
    )
  }
  if (!memberships) return <Spinner />

  const openLeague = (id) => { saveActive(id); setActiveId(id); setGate(false); showView('fantasy') }
  const nav = {
    memberships,
    sport: (s) => {
      if (s === 'golf') return showView('golf')
      let last = 'fantasy'
      try { last = localStorage.getItem('ff_football') || 'fantasy' } catch { /* private mode: fine */ }
      showView(last)
    },
    // values come from the football picker in components/TopBar.jsx
    go: (value) => {
      const [kind, id] = value.split(':')
      if (kind === 'league') openLeague(id)
      else if (kind === 'newleague') { setGate(true); showView('fantasy') }
      else if (kind === 'mock') showView('mock')
      else if (kind === 'squares' || kind === 'newsquares') {
        setSquaresStart((s) => ({ pool: id || '', tab: kind === 'newsquares' ? 'new' : '', n: s.n + 1 }))
        showView('squares')
      }
      else if (kind === 'survivor' || kind === 'newsurvivor') {
        setSurvivorStart((s) => ({ pool: id || '', tab: kind === 'newsurvivor' ? 'new' : 'pool', n: s.n + 1 }))
        showView('survivor')
      }
    },
  }

  if (view === 'golf') return <GolfApp session={session} onSport={nav.sport} />

  if (view === 'mock') return <MockDraft nav={nav} />

  if (view === 'squares') return <Squares key={squaresStart.n} nav={nav} start={squaresStart} />

  if (view === 'survivor') {
    return (
      <SurvivorApp
        key={survivorStart.n}
        session={session}
        nav={nav}
        start={survivorStart}
        onLeague={async (leagueId) => {
          await load()
          openLeague(leagueId)
        }}
      />
    )
  }

  if (memberships.length === 0 || gate) {
    return (
      <LeagueGate
        session={session}
        nav={nav}
        onSurvivor={() => showView('survivor')}
        onMock={() => showView('mock')}
        canCancel={memberships.length > 0}
        onCancel={() => setGate(false)}
        onDone={async (leagueId) => {
          await load()
          openLeague(leagueId)
        }}
      />
    )
  }

  const active = memberships.find((m) => m.league_id === activeId) ?? memberships[0]
  return (
    <LeagueApp
      key={active.league_id}
      session={session}
      leagueId={active.league_id}
      nav={nav}
    />
  )
}
