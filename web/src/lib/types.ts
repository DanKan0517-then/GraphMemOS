// Shared domain types. Field names follow the normalised event schema in
// Appendix 1 and the timeline tables in Table 4.9 of the project report.

export type ConnectorId =
  | 'terminal'
  | 'vscode'
  | 'chrome'
  | 'brave'
  | 'filesystem'
  | 'git'
  | 'github'
  | 'active_window'
  | 'calendar'

/** Every source an event can come from. `voice` is the planned voice layer, not a connector. */
export type SourceId = ConnectorId | 'voice'

export interface MemoryEvent {
  id: string
  timestamp: string // ISO 8601
  source: SourceId
  type: string
  project: string | null
  artifact: string | null
  title?: string | null
  line?: number | null
  column?: number | null
  attributes: Record<string, string | number | boolean | null | string[]>
  /** Human-readable one-liner. Derived on the client, never stored by the backend. */
  summary: string
  episodeId: string | null
}

export interface BrowserTab {
  title: string
  url: string
}

export interface Snapshot {
  file: string | null
  line: number | null
  column: number | null
  tabs: BrowserTab[]
  cwd: string | null
  branch: string | null
}

export interface Episode {
  id: string
  start: string
  end: string
  project: string | null
  goal: string | null
  problem: string | null
  resolution: string | null
  result: string | null
  eventIds: string[]
  snapshot: Snapshot | null
  inProgress: boolean
}

export type NodeType =
  | 'episode'
  | 'project'
  | 'file'
  | 'doc'
  | 'commit'
  | 'outcome'
  | 'pr'
  | 'meeting'

export interface GraphNode {
  id: string
  type: NodeType
  label: string
  sub?: string
  source?: SourceId
  /** Key/value facts shown in the inspector. */
  facts: [string, string][]
  /** Comes from a connector the report does not implement. */
  extension?: boolean
  /** Episode an outcome, commit or other inner node belongs to. */
  episode?: string
}

export type Relation =
  | 'CONTAINS'
  | 'PART_OF'
  | 'USED'
  | 'CAUSED'
  | 'READ_TO_FIX'
  | 'RESOLVED_BY'
  | 'SUPPORTS'
  | 'CHANGED'
  | 'VERIFIED_BY'
  | 'COMMITTED_AS'
  | 'PUBLISHED_AS'
  | 'INTERRUPTED'
  | 'NEXT'

export interface GraphEdge {
  id: string
  source: string
  target: string
  rel: Relation
  extension?: boolean
}

export interface MemoryGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

export interface ArtifactRef {
  kind: string
  name: string
  ref?: string
  line?: number | null
}

export interface RetrievalStage {
  key: 'plan' | 'temporal' | 'graph' | 'vector' | 'assemble'
  label: string
  detail: string
  hits: string[]
}

export interface AskResult {
  question: string
  answer: string
  grounded: boolean
  evidence: string[] // episode ids
  eventIds: string[]
  artifacts: ArtifactRef[]
  stages: RetrievalStage[] | null // null when the backend does not report stages
  origin: 'demo' | 'live'
  askedAt: string
}

export type DataMode = 'demo' | 'live'
