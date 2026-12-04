import { useState } from 'react'
import { Notice, Tabs } from '../ui'
import LeagueSettings from './LeagueSettings'
import ScoringEditor from './ScoringEditor'
import RosterRules from './RosterRules'
import KeeperRules from './KeeperRules'
import DraftOrder from './DraftOrder'
import TeamRosters from './TeamRosters'
import PastLineups from './PastLineups'
import Members from './Members'
import Schedule from './Schedule'
import WaiverSettings from './WaiverSettings'
import NflData from './NflData'
import ActivityLog from './ActivityLog'

const SECTIONS = [
  { id: 'settings', label: 'Settings', Component: LeagueSettings },
  { id: 'scoring', label: 'Scoring', Component: ScoringEditor },
  { id: 'roster', label: 'Lineup slots', Component: RosterRules },
  { id: 'keepers', label: 'Keepers', Component: KeeperRules },
  { id: 'waivers', label: 'Waivers', Component: WaiverSettings },
  { id: 'schedule', label: 'Schedule', Component: Schedule },
  { id: 'draft', label: 'Draft order', Component: DraftOrder },
  { id: 'rosters', label: 'Team rosters', Component: TeamRosters },
  { id: 'pastlineups', label: 'Past lineups', Component: PastLineups },
  { id: 'nfl', label: 'NFL data', Component: NflData },
  { id: 'members', label: 'Members', Component: Members },
  { id: 'activity', label: 'Activity', Component: ActivityLog },
]

export default function CommissionerTools() {
  const [section, setSection] = useState('settings')
  const { Component } = SECTIONS.find((s) => s.id === section)
  return (
    <div className="space-y-4">
      <Notice tone="info">
        Commissioner changes are recorded in the Activity log, which every member of the league can see.
      </Notice>
      <Tabs tabs={SECTIONS} value={section} onChange={setSection} />
      <Component key={section} />
    </div>
  )
}
