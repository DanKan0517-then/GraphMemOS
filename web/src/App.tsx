import { useEffect } from 'react'
import { Shell } from './app/Shell'
import { AskPage } from './app/pages/Ask'
import { ConnectorsPage } from './app/pages/Connectors'
import { EpisodesPage, TimelinePage } from './app/pages/Episodes'
import { GraphPage } from './app/pages/GraphPage'
import { Overview } from './app/pages/Overview'
import { RestorePage } from './app/pages/Restore'
import { SettingsPage } from './app/pages/Settings'
import { VoicePage } from './app/pages/Voice'
import { Landing } from './landing/Landing'
import { useRoute, type WorkspacePage } from './lib/router'
import { useStore } from './lib/store'

const PAGES: Record<WorkspacePage, () => JSX.Element> = {
  overview: Overview,
  timeline: TimelinePage,
  episodes: EpisodesPage,
  graph: GraphPage,
  ask: AskPage,
  restore: RestorePage,
  voice: VoicePage,
  connectors: ConnectorsPage,
  settings: SettingsPage,
}

const TITLES: Record<WorkspacePage, string> = {
  overview: 'Overview',
  timeline: 'Memory Timeline',
  episodes: 'Episodic Memory',
  graph: 'Knowledge Graph',
  ask: 'Ask Your Memory',
  restore: 'Workspace Restoration',
  voice: 'Voice Commands',
  connectors: 'Connectors',
  settings: 'Settings',
}

export default function App() {
  const route = useRoute()
  const { reducedMotion } = useStore()

  useEffect(() => {
    document.title = route.area === 'workspace' ? `${TITLES[route.page]} · GraphMemOS` : 'GraphMemOS'
    if (route.area === 'workspace') window.scrollTo({ top: 0 })
  }, [route.area, route.page])

  useEffect(() => {
    document.documentElement.classList.toggle('reduce-motion', reducedMotion)
  }, [reducedMotion])

  if (route.area === 'workspace') {
    const Page = PAGES[route.page]
    return (
      <Shell page={route.page}>
        <Page key={route.page} />
      </Shell>
    )
  }
  return <Landing section={route.section} />
}
