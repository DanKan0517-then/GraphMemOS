// Connector catalogue. `report` records what the project report says about
// each connector, so the UI never presents a planned connector as built.

import type { ConnectorId } from './types'

export type ConnectorCategory = 'Local activity' | 'Browser' | 'Version control' | 'Remote repository' | 'System activity' | 'Calendar'

export type ReportStatus =
  | 'real' // runs on real activity in the prototype
  | 'scripted' // same schema, events emitted by the prototype's manual connector
  | 'not-in-report' // proposed extension; no implementation exists

export type ConnectionStatus = 'connected' | 'disconnected' | 'permission' | 'error' | 'demo'

export interface EventSpec {
  type: string
  description: string
}

export interface ConnectorSpec {
  id: ConnectorId
  name: string
  category: ConnectorCategory
  purpose: string
  observes: string
  mechanism: string
  report: ReportStatus
  reportNote: string
  events: EventSpec[]
  memory: string[]
  permissions: string[]
  collected: string[]
  excluded: string[]
  storage: string
  activation: string[]
}

const LOCAL_STORE = 'Local timeline store on this machine (SQLite in the prototype, PostgreSQL in production). Nothing leaves the machine.'

export const CONNECTORS: ConnectorSpec[] = [
  {
    id: 'terminal',
    name: 'Terminal',
    category: 'Local activity',
    purpose: 'Preserve command-line workflow context.',
    observes: 'Commands, working directory and exit codes',
    mechanism: 'VS Code terminal API through the GraphMemOS extension; a standalone shell hook (zsh/bash preexec) is a proposed extension.',
    report: 'scripted',
    reportNote: 'The report captures terminal_command and test_run through the VS Code extension. In the prototype these come from the scripted manual connector.',
    events: [
      { type: 'command_executed', description: 'A command started, with its working directory.' },
      { type: 'command_finished', description: 'Exit code and duration of a finished command.' },
      { type: 'test_run', description: 'Test command outcome (passed / failed counts).' },
    ],
    memory: ['A non-zero exit becomes a Problem candidate.', 'A later zero exit of the same command marks the Resolution as verified.', 'The working directory links the command to a project.'],
    permissions: ['GraphMemOS VS Code extension installed', 'Optional: shell hook added to ~/.zshrc or ~/.bashrc'],
    collected: ['Command line after secret scrubbing', 'Working directory', 'Exit code, duration, timestamp'],
    excluded: ['Command output (not persisted by default)', 'Interactive input and passwords', 'Lines matching secret patterns (tokens, keys, export FOO=…)'],
    storage: LOCAL_STORE,
    activation: ['Install the GraphMemOS VS Code extension.', 'Point it at the backend (default 127.0.0.1:8765).', 'Optionally enable the shell hook for terminals outside VS Code.'],
  },
  {
    id: 'vscode',
    name: 'VS Code',
    category: 'Local activity',
    purpose: 'Understand development activity inside the editor.',
    observes: 'Files opened, cursor position, tests',
    mechanism: 'VS Code Extension API (workspace, editor, debug, terminal).',
    report: 'scripted',
    reportNote: 'Designed in Table 4.2 and owned by the extension work stream. The prototype emits the same event types from a scripted connector.',
    events: [
      { type: 'file_opened', description: 'A file was opened or focused.' },
      { type: 'cursor_changed', description: 'Last known line and column, used for exact restoration.' },
      { type: 'terminal_command', description: 'A command run in the integrated terminal.' },
      { type: 'test_run', description: 'A test run and its result.' },
    ],
    memory: ['Opened and edited files become USED artifacts of the episode.', 'The last cursor position is stored in the episode snapshot.', 'Test failures and passes become Outcome nodes.'],
    permissions: ['GraphMemOS extension installed in VS Code', 'Workspace trust for the project folder'],
    collected: ['File path, workspace, line and column', 'Event type and timestamp'],
    excluded: ['File contents and keystrokes', 'Files outside the allow-listed workspaces'],
    storage: LOCAL_STORE,
    activation: ['Install the GraphMemOS VS Code extension.', 'Open a workspace inside an allow-listed folder.', 'Confirm the backend address in the extension settings.'],
  },
  {
    id: 'chrome',
    name: 'Chrome',
    category: 'Browser',
    purpose: 'Connect browser research with coding decisions.',
    observes: 'Tab title, URL and visit time',
    mechanism: 'Chrome extension (active tab and history hooks).',
    report: 'scripted',
    reportNote: 'Designed in Table 4.2. The prototype emits tab_opened events from a scripted connector.',
    events: [
      { type: 'tab_opened', description: 'A tab was opened, with title and URL.' },
      { type: 'tab_focused', description: 'A tab became active.' },
      { type: 'tab_closed', description: 'A tab was closed.' },
    ],
    memory: ['Pages read between a failure and a fix are linked with READ_TO_FIX.', 'Documentation becomes an Artifact shared across episodes.', 'Open tabs are saved in the workspace snapshot.'],
    permissions: ['GraphMemOS Chrome extension installed', 'tabs and history permissions in Chrome'],
    collected: ['URL, page title, timestamps'],
    excluded: ['Page contents', 'Passwords, cookies, form data', 'Domains on the exclusion list (banking, mail by default)'],
    storage: LOCAL_STORE,
    activation: ['Load the GraphMemOS extension in chrome://extensions.', 'Review the domain exclusion list.', 'Point the extension at the backend address.'],
  },
  {
    id: 'brave',
    name: 'Brave',
    category: 'Browser',
    purpose: 'Track research done in Brave separately from Chrome.',
    observes: 'Tab title, URL and visit time',
    mechanism: 'The same Chromium extension build, loaded in Brave and reporting source = "brave".',
    report: 'not-in-report',
    reportNote: 'Not part of the report. Brave runs Chromium extensions, so the Chrome connector logic can be shared, but it needs its own source id, status and exclusions.',
    events: [
      { type: 'tab_opened', description: 'A tab was opened, with title and URL.' },
      { type: 'tab_focused', description: 'A tab became active.' },
      { type: 'tab_closed', description: 'A tab was closed.' },
    ],
    memory: ['Research tabs link to the episode in which they were opened.', 'Kept distinct from Chrome so the source of each page is visible.'],
    permissions: ['Extension loaded in brave://extensions', 'tabs and history permissions in Brave'],
    collected: ['URL, page title, timestamps'],
    excluded: ['Page contents', 'Private windows and Tor windows', 'Passwords, cookies, Brave Rewards and wallet data'],
    storage: LOCAL_STORE,
    activation: ['Build the shared browser extension with source = "brave".', 'Load it in Brave.', 'Add Brave to the backend connector allow-list.'],
  },
  {
    id: 'filesystem',
    name: 'Filesystem',
    category: 'Local activity',
    purpose: 'Observe changes in explicitly selected project folders.',
    observes: 'Create, modify, delete and rename',
    mechanism: 'Python watchdog observer on allow-listed folders.',
    report: 'real',
    reportNote: 'Implemented. A real watchdog observer picks up file events from disk in the prototype (Table 5.1).',
    events: [
      { type: 'created', description: 'A file was created.' },
      { type: 'modified', description: 'A file changed, with size delta.' },
      { type: 'deleted', description: 'A file was removed.' },
      { type: 'renamed', description: 'A file was moved or renamed.' },
    ],
    memory: ['Edits between a failure and a pass become the Resolution.', 'Corroborates editor saves; duplicates are dropped by hash.', 'Files later in the same commit are linked retroactively.'],
    permissions: ['Read access to the selected folders only'],
    collected: ['Path, event type, size delta, timestamp'],
    excluded: ['File contents', '.git, node_modules, editor swap files', 'Anything outside the selected folders'],
    storage: LOCAL_STORE,
    activation: ['List the project folders to watch in the settings file.', 'Start the backend; the observer starts with it.'],
  },
  {
    id: 'git',
    name: 'Git',
    category: 'Version control',
    purpose: 'Connect local activity to version-control history.',
    observes: 'Branches, commits, merges, push and pull',
    mechanism: 'GitPython reader today; local hooks and a CLI wrapper in the production design.',
    report: 'real',
    reportNote: 'Implemented. The prototype reads real commit history with GitPython (Table 5.1).',
    events: [
      { type: 'branch_created', description: 'A branch was created.' },
      { type: 'branch_switched', description: 'The active branch changed.' },
      { type: 'commit_created', description: 'Hash, message and changed files.' },
      { type: 'merge', description: 'A merge commit.' },
      { type: 'push / pull', description: 'Remote sync, when the hook can observe it.' },
    ],
    memory: ['The commit message is the strongest signal for the episode Goal.', 'Commits close an episode and become its Result.', 'The branch is stored in the snapshot for restoration.'],
    permissions: ['Read access to the repository', 'Optional: hooks installed in .git/hooks'],
    collected: ['Commit hash, message, author time, changed file paths, branch'],
    excluded: ['Diff contents', 'Credentials and remote URLs with tokens'],
    storage: LOCAL_STORE,
    activation: ['Add the repository path to the settings file.', 'Optionally install hooks for push and pull events.'],
  },
  {
    id: 'github',
    name: 'GitHub',
    category: 'Remote repository',
    purpose: 'Connect local work to pull requests, issues and reviews.',
    observes: 'Pull requests, issues, reviews, merges',
    mechanism: 'Authenticated GitHub API or webhooks, through the backend only.',
    report: 'not-in-report',
    reportNote: 'Not part of the report. Kept separate from local Git: it reports what happened on the remote, not on this machine.',
    events: [
      { type: 'pull_request_opened', description: 'A PR was opened from a local branch.' },
      { type: 'pull_request_reviewed', description: 'A review was submitted.' },
      { type: 'pull_request_merged', description: 'A PR was merged.' },
      { type: 'issue_linked', description: 'An issue referenced by a commit or PR.' },
    ],
    memory: ['A PR links to the commit that closed an episode (PUBLISHED_AS).', 'Review comments can become follow-up Problems.', 'Issues give an episode a stated Goal.'],
    permissions: ['GitHub App or fine-grained token with read-only access to selected repositories', 'Token stored by the backend, never in this page'],
    collected: ['Repository, PR and issue numbers, titles, states, timestamps, links'],
    excluded: ['Private repositories not selected', 'Comment bodies unless enabled', 'Access tokens in events, logs or memory'],
    storage: LOCAL_STORE,
    activation: ['Create a GitHub App or fine-grained token with read access.', 'Store it in the backend secrets file.', 'Select repositories to follow.'],
  },
  {
    id: 'active_window',
    name: 'Active Window',
    category: 'System activity',
    purpose: 'Keep high-level application-switching context.',
    observes: 'Foreground app and switch times',
    mechanism: 'A local agent using OS accessibility APIs. A web page cannot observe other windows.',
    report: 'not-in-report',
    reportNote: 'Not part of the report. Needs an installed local agent with operating-system permission.',
    events: [
      { type: 'app_switched', description: 'Foreground application changed.' },
      { type: 'window_title_changed', description: 'Window title, when permitted and filtered.' },
    ],
    memory: ['Switches away and back mark interruptions inside an episode.', 'Helps place boundaries when the project changes.'],
    permissions: ['Local agent installed', 'macOS: Accessibility and Screen Recording (titles); Windows/Linux: equivalent'],
    collected: ['Application name, timestamps', 'Window title only when enabled and filtered'],
    excluded: ['Screenshots and screen content', 'Titles from excluded apps (mail, chat, password managers)'],
    storage: LOCAL_STORE,
    activation: ['Install the GraphMemOS local agent.', 'Grant the OS permission it asks for.', 'Choose whether window titles are recorded.'],
  },
  {
    id: 'calendar',
    name: 'Calendar',
    category: 'Calendar',
    purpose: 'Relate sessions to meetings and interruptions.',
    observes: 'Event titles and time intervals',
    mechanism: 'Calendar API (Google or Microsoft) or a local ICS feed, with read-only scope.',
    report: 'not-in-report',
    reportNote: 'Not part of the report, which scopes out communication tools. Calendar would supply time intervals only.',
    events: [
      { type: 'meeting_started', description: 'A scheduled event began.' },
      { type: 'meeting_ended', description: 'A scheduled event ended.' },
    ],
    memory: ['Meetings explain gaps inside an episode (INTERRUPTED).', 'Meeting titles can name a project or task.'],
    permissions: ['Read-only calendar scope, granted explicitly'],
    collected: ['Event title, start and end'],
    excluded: ['Descriptions, attendees, locations and links', 'Calendars not selected'],
    storage: LOCAL_STORE,
    activation: ['Authorise read-only calendar access in the backend.', 'Select the calendars to include.', 'Set title exclusions.'],
  },
]

export const connectorById = Object.fromEntries(CONNECTORS.map((c) => [c.id, c])) as Record<ConnectorId, ConnectorSpec>

export const REPORT_STATUS_LABEL: Record<ReportStatus, string> = {
  real: 'Prototype · real',
  scripted: 'Prototype · scripted',
  'not-in-report': 'Proposed extension',
}

export const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connected: 'Connected',
  disconnected: 'Not connected',
  permission: 'Permission required',
  error: 'Error',
  demo: 'Demo',
}
