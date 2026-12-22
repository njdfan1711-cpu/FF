import { useState } from 'react'
import { Notice, Stack, Tabs, useLeague } from '../ui'
import LeagueSettings from './LeagueSettings'
import ScoringEditor from './ScoringEditor'
import RosterRules from './RosterRules'
import KeeperRules from './KeeperRules'
import DraftOrder from './DraftOrder'
import DraftSettings from './DraftSettings'
import TeamRosters from './TeamRosters'
import PastLineups from './PastLineups'
import ImportRosters from './ImportRosters'
import Members from './Members'
import Schedule from './Schedule'
import Divisions from './Divisions'
import Billing from './Billing'
import DynastySettings from './DynastySettings'
import FormatSettings from './FormatSettings'
import GuillotineSettings from './GuillotineSettings'
import WaiverSettings from './WaiverSettings'
import PlayoffSettings from './PlayoffSettings'
import NflData from './NflData'
import ActivityLog from './ActivityLog'

const SECTIONS = [
  { id: 'settings', label: 'Settings', Component: LeagueSettings },
  { id: 'format', label: 'Format', Component: FormatSettings },
  { id: 'dynasty', label: 'Dynasty', Component: DynastySettings },
  { id: 'scoring', label: 'Scoring', Component: ScoringEditor },
  { id: 'roster', label: 'Lineup slots', Component: RosterRules },
  { id: 'keepers', label: 'Keepers', Component: KeeperRules },
  { id: 'waivers', label: 'Waivers', Component: WaiverSettings },
  { id: 'playoffs', label: 'Playoffs & trades', Component: PlayoffSettings },
  { id: 'billing', label: 'Upgrade', Component: Billing },
  { id: 'divisions', label: 'Divisions', Component: Divisions },
  { id: 'schedule', label: 'Schedule', Component: Schedule },
  { id: 'guillotine', label: 'Guillotine', Component: GuillotineSettings },
  { id: 'drafttype', label: 'Draft type', Component: DraftSettings },
  { id: 'draft', label: 'Draft order', Component: DraftOrder },
  { id: 'rosters', label: 'Team rosters', Component: TeamRosters },
  { id: 'import', label: 'Import rosters', Component: ImportRosters },
  { id: 'pastlineups', label: 'Past lineups', Component: PastLineups },
  { id: 'nfl', label: 'NFL data', Component: NflData },
  { id: 'members', label: 'Members', Component: Members },
  { id: 'activity', label: 'Activity', Component: ActivityLog },
]

export default function CommissionerTools({ initial }) {
  const { league } = useLeague()
  // guillotine and points-only leagues have no schedule; Start 'em once has no draft, rosters or waivers
  const hidden = [
    ...(league.guillotine_enabled || (league.once_enabled && !league.once_head_to_head) ? ['schedule', 'divisions'] : []),
    ...(league.once_enabled ? ['keepers', 'waivers', 'draft', 'drafttype', 'rosters', 'import'] : []),
  ]
  if (league.dynasty_enabled) hidden.push('keepers', 'guillotine', 'format')
  const sections = SECTIONS.filter((s) => !hidden.includes(s.id))
  const [section, setSection] = useState(sections.some((s) => s.id === initial) ? initial : 'settings')
  const { Component } = sections.find((s) => s.id === section) ?? sections[0]
  return (
    <Stack>
      <Notice tone="info">
        Commissioner changes are recorded in the Activity log, which every member of the league can see.
      </Notice>
      <Tabs tabs={sections} value={section} onChange={setSection} />
      <Component key={section} />
    </Stack>
  )
}
