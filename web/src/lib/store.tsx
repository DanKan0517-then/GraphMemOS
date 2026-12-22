import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ApiError, DEFAULT_BASE_URL, GraphMemApi } from './api'
import { CONNECTORS, type ConnectionStatus } from './connectors'
import { demo, demoGraph } from './demo'
import type { Dataset } from './reasoning'
import type { AskResult, ConnectorId, DataMode, Episode, GraphEdge, GraphNode, MemoryGraph } from './types'

export type BackendState = 'unknown' | 'checking' | 'online' | 'offline'

export interface LiveConnectorStatus {
  status: ConnectionStatus
  lastEvent: string | null
  count: number | null
  error?: string
}

interface Settings {
  mode: DataMode
  baseUrl: string
  motion: 'system' | 'reduce' | 'full'
  excludedDomains: string[]
  watchedFolders: string[]
  titleFilters: string[]
  commandOutput: boolean
}

const DEFAULT_SETTINGS: Settings = {
  mode: 'demo',
  baseUrl: DEFAULT_BASE_URL,
  motion: 'system',
  excludedDomains: ['mail.google.com', 'web.whatsapp.com', '*.bank', 'accounts.google.com'],
  watchedFolders: ['/home/dev/shopapi'],
  titleFilters: ['1Password', 'Bitwarden', 'Slack', 'Mail'],
  commandOutput: false,
}

const KEY = 'graphmemos.settings.v1'
function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : DEFAULT_SETTINGS
  } catch {
    return DEFAULT_SETTINGS
  }
}

/** Builds the graph the UI can honestly show from GET /episodes alone. */
export function graphFromEpisodes(episodes: Episode[]): MemoryGraph {
  const nodes = new Map<string, GraphNode>()
  const edges: GraphEdge[] = []
  const add = (n: GraphNode) => nodes.set(n.id, nodes.get(n.id) ?? n)
  const link = (source: string, rel: GraphEdge['rel'], target: string) => edges.push({ id: `${source}-${rel}-${target}`, source, target, rel })
  const sorted = [...episodes].sort((a, b) => a.start.localeCompare(b.start))
  sorted.forEach((ep, i) => {
    add({ id: ep.id, type: 'episode', label: ep.goal ?? ep.id, sub: `Episode · ${ep.id}`, facts: [['Goal', ep.goal ?? '—'], ['Problem', ep.problem ?? '—'], ['Resolution', ep.resolution ?? '—'], ['Result', ep.result ?? '—']] })
    if (ep.project) {
      add({ id: `proj:${ep.project}`, type: 'project', label: ep.project, sub: 'Project', facts: [['Source', 'GET /episodes']] })
      link(ep.id, 'PART_OF', `proj:${ep.project}`)
    }
    const s = ep.snapshot
    if (s?.file) {
      const name = s.file.split('/').pop()!
      add({ id: `file:${s.file}`, type: 'file', label: name, sub: s.file, facts: [['Path', s.file], ['Source', 'episode snapshot']] })
      link(ep.id, 'USED', `file:${s.file}`)
    }
    s?.tabs.forEach((t) => {
      add({ id: `doc:${t.url}`, type: 'doc', label: t.title, sub: t.url, facts: [['URL', t.url], ['Source', 'episode snapshot']] })
      link(ep.id, 'USED', `doc:${t.url}`)
    })
    if (i > 0) link(sorted[i - 1].id, 'NEXT', ep.id)
  })
  return { nodes: [...nodes.values()], edges }
}

interface Store {
  settings: Settings
  update: (patch: Partial<Settings>) => void
  api: GraphMemApi
  backend: { state: BackendState; checkedAt: string | null; error: string | null }
  checkBackend: () => Promise<void>
  live: { episodes: Episode[]; loading: boolean; error: string | null; loadedAt: string | null }
  loadLive: () => Promise<void>
  data: Dataset
  isDemo: boolean
  capturePaused: boolean
  setCapturePaused: (v: boolean) => void
  connectorPaused: Record<ConnectorId, boolean>
  toggleConnector: (id: ConnectorId) => void
  connectorStatus: (id: ConnectorId) => LiveConnectorStatus
  liveConnectorsReported: boolean
  askHistory: AskResult[]
  pushAsk: (r: AskResult) => void
  reducedMotion: boolean
}

const Ctx = createContext<Store | null>(null)

export function StoreProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(loadSettings)
  const [backend, setBackend] = useState<Store['backend']>({ state: 'unknown', checkedAt: null, error: null })
  const [live, setLive] = useState<Store['live']>({ episodes: [], loading: false, error: null, loadedAt: null })
  const [liveConnectors, setLiveConnectors] = useState<Record<string, LiveConnectorStatus> | null>(null)
  const [capturePaused, setCapturePaused] = useState(false)
  const [connectorPaused, setConnectorPaused] = useState(() => Object.fromEntries(CONNECTORS.map((c) => [c.id, false])) as Record<ConnectorId, boolean>)
  const [askHistory, setAskHistory] = useState<AskResult[]>([])
  const [systemReduce, setSystemReduce] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches)

  useEffect(() => {
    const mq = matchMedia('(prefers-reduced-motion: reduce)')
    const fn = () => setSystemReduce(mq.matches)
    mq.addEventListener?.('change', fn)
    return () => mq.removeEventListener?.('change', fn)
  }, [])

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => {
      const next = { ...s, ...patch }
      try {
        localStorage.setItem(KEY, JSON.stringify(next))
      } catch {
        /* storage unavailable */
      }
      return next
    })
  }, [])

  const api = useMemo(() => new GraphMemApi(settings.baseUrl), [settings.baseUrl])
  const apiRef = useRef(api)
  apiRef.current = api

  const loadLive = useCallback(async () => {
    setLive((l) => ({ ...l, loading: true, error: null }))
    try {
      const episodes = await apiRef.current.episodes()
      setLive({ episodes, loading: false, error: null, loadedAt: new Date().toISOString() })
    } catch (e) {
      setLive((l) => ({ ...l, loading: false, error: (e as Error).message }))
    }
  }, [])

  const checkBackend = useCallback(async () => {
    setBackend((b) => ({ ...b, state: 'checking' }))
    try {
      await apiRef.current.episodes()
      setBackend({ state: 'online', checkedAt: new Date().toISOString(), error: null })
      // GET /connectors is not in the report's API. Use it only if a backend provides it.
      try {
        const res = await fetch(apiRef.current.baseUrl.replace(/\/$/, '') + '/connectors')
        if (res.ok) {
          const body = await res.json()
          if (Array.isArray(body)) {
            const map: Record<string, LiveConnectorStatus> = {}
            for (const c of body) {
              if (c && typeof c.id === 'string') {
                const st = ['connected', 'disconnected', 'permission', 'error'].includes(c.status) ? c.status : 'disconnected'
                map[c.id] = { status: st, lastEvent: typeof c.last_event === 'string' ? c.last_event : null, count: typeof c.count === 'number' ? c.count : null, error: typeof c.error === 'string' ? c.error : undefined }
              }
            }
            setLiveConnectors(map)
          }
        } else setLiveConnectors(null)
      } catch {
        setLiveConnectors(null)
      }
    } catch (e) {
      setBackend({ state: 'offline', checkedAt: new Date().toISOString(), error: e instanceof ApiError ? e.message : String(e) })
    }
  }, [])

  useEffect(() => {
    if (settings.mode === 'live') {
      checkBackend()
      loadLive()
    }
  }, [settings.mode, settings.baseUrl, checkBackend, loadLive])

  const isDemo = settings.mode === 'demo'
  const data: Dataset = useMemo(
    () => (isDemo ? { events: demo.events, episodes: demo.episodes, graph: demoGraph } : { events: [], episodes: live.episodes, graph: graphFromEpisodes(live.episodes) }),
    [isDemo, live.episodes],
  )

  const connectorStatus = useCallback(
    (id: ConnectorId): LiveConnectorStatus => {
      if (isDemo) {
        const evs = demo.events.filter((e) => e.source === id)
        const last = evs.map((e) => e.timestamp).sort().pop() ?? null
        return { status: 'demo', lastEvent: last, count: evs.length }
      }
      if (backend.state !== 'online') return { status: 'disconnected', lastEvent: null, count: null, error: backend.error ?? 'Backend not reachable' }
      const reported = liveConnectors?.[id]
      if (reported) return reported
      return { status: 'disconnected', lastEvent: null, count: null }
    },
    [isDemo, backend, liveConnectors],
  )

  const value: Store = {
    settings,
    update,
    api,
    backend,
    checkBackend,
    live,
    loadLive,
    data,
    isDemo,
    capturePaused,
    setCapturePaused,
    connectorPaused,
    toggleConnector: (id) => setConnectorPaused((p) => ({ ...p, [id]: !p[id] })),
    connectorStatus,
    liveConnectorsReported: !!liveConnectors,
    askHistory,
    pushAsk: (r) => setAskHistory((h) => [r, ...h].slice(0, 20)),
    reducedMotion: settings.motion === 'reduce' || (settings.motion === 'system' && systemReduce),
  }

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useStore() {
  const s = useContext(Ctx)
  if (!s) throw new Error('useStore outside StoreProvider')
  return s
}
