import { useCallback, useEffect, useState } from 'react'
import { supabase, unwrap } from './lib/supabase'
import AuthScreen from './screens/AuthScreen'
import LeagueGate from './screens/LeagueGate'
import LeagueApp from './screens/LeagueApp'
import { Button, Notice, Spinner } from './ui'
import { ThemeFooter, ThemeProvider } from './lib/theme'
import SurvivorApp from './survivor/SurvivorApp'
import MockDraft from './mock/MockDraft'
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
  const showView = (next) => {
    try { localStorage.setItem('ff_view', next) } catch { /* private mode: fine */ }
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

  if (view === 'golf') return <GolfApp session={session} onExit={() => showView('fantasy')} />

  if (view === 'mock') return <MockDraft onExit={() => showView('fantasy')} />

  if (view === 'survivor') {
    return (
      <SurvivorApp
        session={session}
        hasLeagues={memberships.length > 0}
        onFantasy={() => showView('fantasy')}
        onMock={() => showView('mock')}
        onGolf={() => showView('golf')}
        onLeague={async (leagueId) => {
          saveActive(leagueId)
          setActiveId(leagueId)
          await load()
          showView('fantasy')
        }}
      />
    )
  }

  if (memberships.length === 0 || gate) {
    return (
      <LeagueGate
        session={session}
        onSurvivor={() => showView('survivor')}
        onMock={() => showView('mock')}
        onGolf={() => showView('golf')}
        canCancel={memberships.length > 0}
        onCancel={() => setGate(false)}
        onDone={async (leagueId) => {
          saveActive(leagueId)
          setActiveId(leagueId)
          setGate(false)
          await load()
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
      memberships={memberships}
      onSwitch={(id) => { saveActive(id); setActiveId(id) }}
      onAddLeague={() => setGate(true)}
      onSurvivor={() => showView('survivor')}
      onMock={() => showView('mock')}
      onGolf={() => showView('golf')}
    />
  )
}
