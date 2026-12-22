// Demonstration dataset.
//
// The JWT session is the running example from Table 1.1 of the report, with
// the snapshot, commit and branch from Appendix 5 and the README edit from
// Section 6.1. The refresh-token episode comes from Appendix 4. Events from
// Terminal, Brave, GitHub, Active Window and Calendar are illustrative only:
// those connectors are not implemented in the report's prototype.
//
// Timestamps are anchored to the viewer's clock so that "yesterday" questions
// behave the way they would on a real machine.

import type { Episode, GraphEdge, GraphNode, MemoryEvent, MemoryGraph, SourceId } from './types'

const ROOT = '/home/dev/shopapi'

function anchors() {
  const now = new Date()
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  // Keep every sample event in the past: before 11:00 the whole set shifts back a day.
  if (now.getHours() < 11) today.setDate(today.getDate() - 1)
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  return { today, yesterday }
}

function at(day: Date, hh: number, mm: number, ss = 0) {
  const d = new Date(day)
  d.setHours(hh, mm, ss, 0)
  return d.toISOString()
}

type Raw = Omit<MemoryEvent, 'id' | 'attributes' | 'project'> & {
  attributes?: MemoryEvent['attributes']
  project?: string | null
}

let seq = 0
function ev(e: Raw): MemoryEvent {
  seq += 1
  const hash = (seq * 2654435761).toString(16).slice(-6)
  return { id: `evt_${hash}`, project: 'shopapi', attributes: {}, ...e }
}

function build() {
  seq = 0
  const { today: T, yesterday: Y } = anchors()
  const JWT_DOCS = 'https://fastapi.tiangolo.com/tutorial/security/oauth2-jwt/'
  const PG_DOCS = 'https://www.postgresql.org/docs/current/libpq-connect.html'
  const SO_URL = 'https://stackoverflow.com/questions/tagged/asyncpg'
  const RFC = 'https://datatracker.ietf.org/doc/html/rfc6749#section-6'

  const e1 = 'ep-001'
  const e2 = 'ep-002'
  const e3 = 'ep-003'

  const events: MemoryEvent[] = [
    ev({ timestamp: at(Y, 17, 59, 58), source: 'active_window', type: 'app_switched', artifact: null, title: 'Visual Studio Code', summary: 'Switched to Visual Studio Code', attributes: { app: 'code', window_title: 'shopapi — Visual Studio Code' }, episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 0, 4), source: 'vscode', type: 'workspace_opened', artifact: ROOT, summary: 'Opened workspace shopapi', episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 1, 30), source: 'git', type: 'branch_created', artifact: ROOT, summary: 'Created branch feature/jwt-auth', attributes: { branch: 'feature/jwt-auth', from: 'main' }, episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 3, 12), source: 'vscode', type: 'file_opened', artifact: `${ROOT}/app/auth.py`, line: 1, column: 1, summary: 'Opened app/auth.py', episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 7, 2), source: 'chrome', type: 'tab_opened', artifact: JWT_DOCS, title: 'OAuth2 with Password, Bearer with JWT tokens · FastAPI', summary: 'Read FastAPI JWT documentation', episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 20, 31), source: 'filesystem', type: 'modified', artifact: `${ROOT}/app/auth.py`, summary: 'Modified app/auth.py', attributes: { size_delta: 1432 }, episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 30, 5), source: 'terminal', type: 'command_executed', artifact: ROOT, summary: 'Ran pytest tests/test_auth.py', attributes: { command: 'pytest tests/test_auth.py', cwd: ROOT }, episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 35, 9), source: 'terminal', type: 'command_finished', artifact: ROOT, summary: 'pytest exited with code 1', attributes: { command: 'pytest tests/test_auth.py', exit_code: 1, duration_s: 7.1 }, episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 35, 10), source: 'vscode', type: 'test_run', artifact: `${ROOT}/tests/test_auth.py`, summary: 'Tests failed: database connection refused during token validation', attributes: { outcome: 'failed', failed: 3, passed: 9, error: 'ConnectionRefusedError' }, episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 38, 44), source: 'brave', type: 'tab_opened', artifact: SO_URL, title: 'asyncpg ConnectionRefusedError on pool acquire · Stack Overflow', summary: 'Researched asyncpg connection errors', episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 40, 20), source: 'chrome', type: 'tab_opened', artifact: PG_DOCS, title: 'PostgreSQL: libpq connection control functions', summary: 'Opened PostgreSQL connection documentation', episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 42, 0), source: 'calendar', type: 'meeting_started', artifact: null, title: 'Project sync', project: null, summary: 'Calendar: Project sync (18:42–18:47)', attributes: { start: at(Y, 18, 42), end: at(Y, 18, 47) }, episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 47, 31), source: 'active_window', type: 'app_switched', artifact: null, title: 'Visual Studio Code', summary: 'Returned to Visual Studio Code', attributes: { app: 'code' }, episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 50, 12), source: 'filesystem', type: 'modified', artifact: `${ROOT}/app/database.py`, summary: 'Modified app/database.py', attributes: { size_delta: 214 }, episodeId: e1 }),
    ev({ timestamp: at(Y, 18, 50, 14), source: 'vscode', type: 'cursor_changed', artifact: `${ROOT}/app/database.py`, line: 17, column: 5, summary: 'Cursor at database.py:17:5', episodeId: e1 }),
    ev({ timestamp: at(Y, 19, 0, 3), source: 'terminal', type: 'command_finished', artifact: ROOT, summary: 'pytest exited with code 0', attributes: { command: 'pytest tests/test_auth.py', exit_code: 0, duration_s: 6.4 }, episodeId: e1 }),
    ev({ timestamp: at(Y, 19, 0, 4), source: 'vscode', type: 'test_run', artifact: `${ROOT}/tests/test_auth.py`, summary: 'Tests passed', attributes: { outcome: 'passed', failed: 0, passed: 12 }, episodeId: e1 }),
    ev({ timestamp: at(Y, 19, 5, 40), source: 'git', type: 'commit_created', artifact: ROOT, summary: 'Commit a1f9c3e: Implement JWT authentication for the shop API', attributes: { hash: 'a1f9c3e', branch: 'feature/jwt-auth', message: 'Implement JWT authentication for the shop API', files: ['app/auth.py', 'app/database.py', 'tests/test_auth.py'] }, episodeId: e1 }),
    ev({ timestamp: at(Y, 19, 8, 2), source: 'git', type: 'push', artifact: ROOT, summary: 'Pushed feature/jwt-auth to origin', attributes: { remote: 'origin', branch: 'feature/jwt-auth' }, episodeId: e1 }),
    ev({ timestamp: at(Y, 19, 12, 27), source: 'github', type: 'pull_request_opened', artifact: 'https://github.com/example/shopapi/pull/14', title: 'Implement JWT authentication', summary: 'Opened pull request #14', attributes: { number: 14, repo: 'example/shopapi', base: 'main' }, episodeId: e1 }),

    ev({ timestamp: at(Y, 22, 9, 40), source: 'filesystem', type: 'modified', artifact: `${ROOT}/README.md`, summary: 'Modified README.md', attributes: { size_delta: 388 }, episodeId: e2 }),

    ev({ timestamp: at(T, 9, 21, 5), source: 'git', type: 'branch_switched', artifact: ROOT, summary: 'Switched to branch feature/refresh-token', attributes: { branch: 'feature/refresh-token' }, episodeId: e3 }),
    ev({ timestamp: at(T, 9, 24, 18), source: 'vscode', type: 'file_opened', artifact: `${ROOT}/app/auth.py`, line: 88, column: 9, summary: 'Opened app/auth.py at line 88', episodeId: e3 }),
    ev({ timestamp: at(T, 9, 31, 50), source: 'chrome', type: 'tab_opened', artifact: RFC, title: 'RFC 6749 §6: Refreshing an Access Token', summary: 'Read RFC 6749 on refresh tokens', episodeId: e3 }),
    ev({ timestamp: at(T, 9, 46, 2), source: 'filesystem', type: 'modified', artifact: `${ROOT}/app/auth.py`, summary: 'Modified app/auth.py', attributes: { size_delta: 610 }, episodeId: e3 }),
    ev({ timestamp: at(T, 9, 58, 37), source: 'terminal', type: 'command_finished', artifact: ROOT, summary: 'pytest exited with code 0', attributes: { command: 'pytest -k refresh', exit_code: 0, duration_s: 3.2 }, episodeId: e3 }),
    ev({ timestamp: at(T, 10, 41, 0), source: 'voice', type: 'voice_command', artifact: null, summary: 'Voice: "why did i change database.py"', attributes: { intent: 'ask_why', text: 'why did i change database.py', ok: true }, episodeId: e3 }),
  ]

  const ids = (ep: string) => events.filter((e) => e.episodeId === ep).map((e) => e.id)

  const episodes: Episode[] = [
    {
      id: e1,
      start: at(Y, 17, 59, 58),
      end: at(Y, 19, 12, 27),
      project: 'shopapi',
      goal: 'Implement JWT authentication for the shop API',
      problem: 'Tests failed: database connection refused during token validation',
      resolution: 'Fixed the connection pool settings in database.py after reading the PostgreSQL connection docs',
      result: 'Tests passed; committed a1f9c3e on feature/jwt-auth',
      eventIds: ids(e1),
      snapshot: {
        file: `${ROOT}/app/database.py`,
        line: 17,
        column: 5,
        tabs: [
          { title: 'OAuth2 with Password, Bearer with JWT tokens · FastAPI', url: JWT_DOCS },
          { title: 'PostgreSQL: libpq connection control functions', url: PG_DOCS },
        ],
        cwd: ROOT,
        branch: 'feature/jwt-auth',
      },
      inProgress: false,
    },
    {
      id: e2,
      start: at(Y, 22, 9, 40),
      end: at(Y, 22, 9, 40),
      project: 'shopapi',
      goal: 'Update README with setup instructions',
      problem: null,
      resolution: null,
      result: 'File modified',
      eventIds: ids(e2),
      snapshot: { file: `${ROOT}/README.md`, line: 1, column: 1, tabs: [], cwd: ROOT, branch: 'feature/jwt-auth' },
      inProgress: false,
    },
    {
      id: e3,
      start: at(T, 9, 21, 5),
      end: at(T, 10, 41, 0),
      project: 'shopapi',
      goal: 'Add a refresh-token endpoint',
      problem: null,
      resolution: null,
      result: 'In progress',
      eventIds: ids(e3),
      snapshot: {
        file: `${ROOT}/app/auth.py`,
        line: 88,
        column: 9,
        tabs: [{ title: 'RFC 6749 §6: Refreshing an Access Token', url: RFC }],
        cwd: ROOT,
        branch: 'feature/refresh-token',
      },
      inProgress: true,
    },
  ]

  return { events, episodes }
}

export const demo = build()

// ---------- Graph ----------

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })

/** Builds the episodic graph (Table 4.10) from the demo episodes and events. */
export function buildDemoGraph(): MemoryGraph {
  const { episodes, events } = demo
  const find = (id: string) => events.find((e) => e.id === id)!
  const byType = (ep: string, t: string) => events.filter((e) => e.episodeId === ep && e.type === t)
  const [ep1, ep2, ep3] = episodes

  const nodes: GraphNode[] = [
    { id: 'proj:shopapi', type: 'project', label: 'shopapi', sub: 'Project', facts: [['Path', ROOT], ['Episodes', '3'], ['Default branch', 'main']] },
    { id: ep1.id, type: 'episode', label: 'JWT authentication', sub: 'Episode · ep-001', facts: [['Goal', ep1.goal!], ['Problem', ep1.problem!], ['Resolution', ep1.resolution!], ['Result', ep1.result!], ['Span', `${fmtTime(ep1.start)} → ${fmtTime(ep1.end)}`]] },
    { id: ep2.id, type: 'episode', label: 'README update', sub: 'Episode · ep-002', facts: [['Goal', ep2.goal!], ['Result', ep2.result!], ['Span', fmtTime(ep2.start)]] },
    { id: ep3.id, type: 'episode', label: 'Refresh-token endpoint', sub: 'Episode · ep-003', facts: [['Goal', ep3.goal!], ['Result', 'In progress'], ['Span', `${fmtTime(ep3.start)} → ${fmtTime(ep3.end)}`]] },
    { id: 'file:auth.py', type: 'file', label: 'auth.py', sub: 'app/auth.py', source: 'vscode', facts: [['Path', `${ROOT}/app/auth.py`], ['Episodes', 'ep-001, ep-003'], ['Last cursor', '88:9']] },
    { id: 'file:database.py', type: 'file', label: 'database.py', sub: 'app/database.py', source: 'filesystem', facts: [['Path', `${ROOT}/app/database.py`], ['Last change', fmtTime(find(byType(ep1.id, 'modified')[1].id).timestamp)], ['Last cursor', '17:5']] },
    { id: 'file:test_auth.py', type: 'file', label: 'test_auth.py', sub: 'tests/test_auth.py', source: 'vscode', facts: [['Path', `${ROOT}/tests/test_auth.py`], ['Runs', '2 (1 failed, 1 passed)']] },
    { id: 'file:README.md', type: 'file', label: 'README.md', sub: 'README.md', source: 'filesystem', facts: [['Path', `${ROOT}/README.md`], ['Size delta', '+388 B']] },
    { id: 'doc:jwt', type: 'doc', label: 'FastAPI JWT docs', sub: 'fastapi.tiangolo.com', source: 'chrome', facts: [['Title', 'OAuth2 with Password, Bearer with JWT tokens'], ['Opened', fmtTime(byType(ep1.id, 'tab_opened')[0].timestamp)], ['Browser', 'Chrome']] },
    { id: 'doc:postgres', type: 'doc', label: 'PostgreSQL docs', sub: 'postgresql.org', source: 'chrome', facts: [['Title', 'libpq connection control functions'], ['Opened', 'Between the failure and the fix'], ['Browser', 'Chrome']] },
    { id: 'doc:so', type: 'doc', label: 'asyncpg thread', sub: 'stackoverflow.com', source: 'brave', extension: true, facts: [['Title', 'asyncpg ConnectionRefusedError on pool acquire'], ['Browser', 'Brave'], ['Connector', 'Not in the report prototype']] },
    { id: 'doc:rfc6749', type: 'doc', label: 'RFC 6749 §6', sub: 'datatracker.ietf.org', source: 'chrome', facts: [['Title', 'Refreshing an Access Token'], ['Browser', 'Chrome']] },
    { id: 'out:fail', episode: 'ep-001', type: 'outcome', label: 'Tests failed', sub: 'Outcome · test_failed', source: 'vscode', facts: [['Error', 'ConnectionRefusedError'], ['Result', '3 failed, 9 passed'], ['Command', 'pytest tests/test_auth.py · exit 1']] },
    { id: 'out:fix', episode: 'ep-001', type: 'outcome', label: 'Pool settings fix', sub: 'Outcome · fix', source: 'filesystem', facts: [['Change', 'app/database.py (+214 B)'], ['Cursor', 'database.py:17:5'], ['Inferred as', 'Resolution (edit between failure and pass)']] },
    { id: 'out:pass', episode: 'ep-001', type: 'outcome', label: 'Tests passed', sub: 'Outcome · test_passed', source: 'vscode', facts: [['Result', '12 passed'], ['Command', 'pytest tests/test_auth.py · exit 0']] },
    { id: 'commit:a1f9c3e', episode: 'ep-001', type: 'commit', label: 'a1f9c3e', sub: 'Git commit', source: 'git', facts: [['Message', 'Implement JWT authentication for the shop API'], ['Branch', 'feature/jwt-auth'], ['Files', 'auth.py, database.py, test_auth.py']] },
    { id: 'pr:14', episode: 'ep-001', type: 'pr', label: 'PR #14', sub: 'GitHub pull request', source: 'github', extension: true, facts: [['Title', 'Implement JWT authentication'], ['Base', 'main'], ['Connector', 'Not in the report prototype']] },
    { id: 'meet:sync', episode: 'ep-001', type: 'meeting', label: 'Project sync', sub: 'Calendar · 5 min', source: 'calendar', extension: true, facts: [['Interval', '18:42 → 18:47'], ['Effect', 'Interruption inside ep-001'], ['Connector', 'Not in the report prototype']] },
  ]

  const E = (source: string, rel: GraphEdge['rel'], target: string, extension = false): GraphEdge => ({
    id: `${source}-${rel}-${target}`,
    source,
    target,
    rel,
    extension,
  })

  const edges: GraphEdge[] = [
    E('proj:shopapi', 'CONTAINS', 'file:auth.py'),
    E('proj:shopapi', 'CONTAINS', 'file:database.py'),
    E('proj:shopapi', 'CONTAINS', 'file:test_auth.py'),
    E('proj:shopapi', 'CONTAINS', 'file:README.md'),
    E(ep1.id, 'PART_OF', 'proj:shopapi'),
    E(ep2.id, 'PART_OF', 'proj:shopapi'),
    E(ep3.id, 'PART_OF', 'proj:shopapi'),
    E(ep1.id, 'USED', 'file:auth.py'),
    E(ep1.id, 'USED', 'file:database.py'),
    E(ep1.id, 'USED', 'file:test_auth.py'),
    E(ep1.id, 'USED', 'doc:jwt'),
    E(ep1.id, 'USED', 'doc:postgres'),
    E('file:auth.py', 'CAUSED', 'out:fail'),
    E('out:fail', 'READ_TO_FIX', 'doc:postgres'),
    E('out:fail', 'READ_TO_FIX', 'doc:so', true),
    E('out:fail', 'RESOLVED_BY', 'out:fix'),
    E('doc:postgres', 'SUPPORTS', 'out:fix'),
    E('out:fix', 'CHANGED', 'file:database.py'),
    E('out:fix', 'VERIFIED_BY', 'out:pass'),
    E('out:fix', 'COMMITTED_AS', 'commit:a1f9c3e'),
    E(ep1.id, 'COMMITTED_AS', 'commit:a1f9c3e'),
    E('commit:a1f9c3e', 'PUBLISHED_AS', 'pr:14', true),
    E('meet:sync', 'INTERRUPTED', ep1.id, true),
    E(ep2.id, 'USED', 'file:README.md'),
    E(ep3.id, 'USED', 'file:auth.py'),
    E(ep3.id, 'USED', 'doc:rfc6749'),
    E(ep1.id, 'NEXT', ep2.id),
    E(ep2.id, 'NEXT', ep3.id),
  ]

  return { nodes, edges }
}

export const demoGraph = buildDemoGraph()

/** The eight-node subgraph used in the landing-page hero. */
export const heroGraph: MemoryGraph = (() => {
  const keep = new Set(['ep-001', 'proj:shopapi', 'file:auth.py', 'file:database.py', 'doc:jwt', 'out:fail', 'out:fix', 'commit:a1f9c3e'])
  return {
    nodes: demoGraph.nodes.filter((n) => keep.has(n.id)).map((n) => (n.id === 'ep-001' ? { ...n, label: 'Dev session' } : n)),
    edges: demoGraph.edges.filter((e) => keep.has(e.source) && keep.has(e.target)),
  }
})()

export const demoSources: SourceId[] = Array.from(new Set(demo.events.map((e) => e.source)))
