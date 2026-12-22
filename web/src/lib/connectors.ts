// Connector catalogue. `report` records what the project report says about
// each connector, so the UI never presents a planned connector as built.

import type { ConnectorId } from './types'

export type ConnectorCategory = 'Local activity' | 'Browser' | 'Version control' | 'Remote repository' | 'System activity' | 'Calendar'

export type ReportStatus =
  | 'built' // implemented in the GraphMemOS app (github.com/DanKan0517-then/GraphMemOS)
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
  /** Where the installed app runs it: on a Mac install and in Docker, or on the Mac install only. */
  runs: 'both' | 'mac'
  events: EventSpec[]
  memory: string[]
  permissions: string[]
  collected: string[]
  excluded: string[]
  storage: string
  activation: string[]
}

const LOCAL_STORE = 'Local timeline store on this machine (SQLite). Nothing leaves the machine.'

export const CONNECTORS: ConnectorSpec[] = [
  {
    id: 'terminal',
    name: 'Terminal',
    category: 'Local activity',
    purpose: 'Preserve command-line workflow context.',
    observes: 'Commands, working directory and exit codes',
    mechanism: 'Shell hook: terminal_hook.zsh (macOS/Linux zsh) or terminal_hook.ps1 (PowerShell), posting each finished command to the local API.',
    report: 'built',
    reportNote: 'Built. The installer adds the hook to ~/.zshrc (zsh) or your PowerShell profile. Bash is not supported yet.',
    runs: 'both',
    events: [
      { type: 'command_executed', description: 'A command started, with its working directory.' },
      { type: 'command_finished', description: 'Exit code and duration of a finished command.' },
      { type: 'test_run', description: 'Test command outcome (passed / failed counts).' },
    ],
    memory: ['A non-zero exit becomes a Problem candidate.', 'A later zero exit of the same command marks the Resolution as verified.', 'The working directory links the command to a project.'],
    permissions: ['A line in ~/.zshrc or the PowerShell profile (added by the installer)'],
    collected: ['Command line after secret scrubbing', 'Working directory', 'Exit code, duration, timestamp'],
    excluded: ['Command output (not persisted by default)', 'Interactive input and passwords', 'Lines matching secret patterns (tokens, keys, export FOO=…)'],
    storage: LOCAL_STORE,
    activation: ['Run the installer; it adds the hook.', 'Open a new terminal window.'],
  },
  {
    id: 'vscode',
    name: 'VS Code',
    category: 'Local activity',
    purpose: 'Understand development activity inside the editor.',
    observes: 'Files opened, cursor position, tests',
    mechanism: 'GraphMemOS VS Code extension (.vsix): file opens, saves with git diffs, creates, deletes and renames.',
    report: 'built',
    reportNote: 'Built. The installer installs it into VS Code when the code command is available.',
    runs: 'both',
    events: [
      { type: 'file_opened', description: 'A file was opened or focused.' },
      { type: 'cursor_changed', description: 'Last known line and column, used for exact restoration.' },
      { type: 'terminal_command', description: 'A command run in the integrated terminal.' },
      { type: 'test_run', description: 'A test run and its result.' },
    ],
    memory: ['Opened and edited files become USED artifacts of the episode.', 'The last cursor position is stored in the episode snapshot.', 'Test failures and passes become Outcome nodes.'],
    permissions: ['GraphMemOS extension installed in VS Code (done by the installer)'],
    collected: ['File path, workspace, line and column', 'Event type and timestamp'],
    excluded: ['File contents and keystrokes', 'Files outside the allow-listed workspaces'],
    storage: LOCAL_STORE,
    activation: ['Run the installer.', 'Reload open VS Code windows once.'],
  },
  {
    id: 'chrome',
    name: 'Chrome',
    category: 'Browser',
    purpose: 'Connect browser research with coding decisions.',
    observes: 'Tab title, URL and visit time',
    mechanism: 'GraphMemOS browser extension (Manifest V3), posting tab activity to 127.0.0.1.',
    report: 'built',
    reportNote: 'Built. Browsers don’t let installers add extensions, so this needs one manual step: Load unpacked.',
    runs: 'both',
    events: [
      { type: 'tab_opened', description: 'A tab was opened, with title and URL.' },
      { type: 'tab_focused', description: 'A tab became active.' },
      { type: 'tab_closed', description: 'A tab was closed.' },
    ],
    memory: ['Pages read between a failure and a fix are linked with READ_TO_FIX.', 'Documentation becomes an Artifact shared across episodes.', 'Open tabs are saved in the workspace snapshot.'],
    permissions: ['Extension loaded in chrome://extensions (manual)', 'tabs permission, localhost access only'],
    collected: ['URL, page title, timestamps'],
    excluded: ['Page contents', 'Passwords, cookies, form data', 'Domains on the exclusion list (banking, mail by default)'],
    storage: LOCAL_STORE,
    activation: ['Open chrome://extensions and turn on Developer mode.', 'Click Load unpacked and pick the chrome-extension folder the installer shows.'],
  },
  {
    id: 'brave',
    name: 'Brave',
    category: 'Browser',
    purpose: 'Track research done in Brave separately from Chrome.',
    observes: 'Tab title, URL and visit time',
    mechanism: 'The same browser extension, loaded in Brave (or Edge).',
    report: 'built',
    reportNote: 'Built (shared with Chrome). Needs the same manual Load unpacked step in brave://extensions.',
    runs: 'both',
    events: [
      { type: 'tab_opened', description: 'A tab was opened, with title and URL.' },
      { type: 'tab_focused', description: 'A tab became active.' },
      { type: 'tab_closed', description: 'A tab was closed.' },
    ],
    memory: ['Research tabs link to the episode in which they were opened.', 'Kept distinct from Chrome so the source of each page is visible.'],
    permissions: ['Extension loaded in brave://extensions (manual)'],
    collected: ['URL, page title, timestamps'],
    excluded: ['Page contents', 'Private windows and Tor windows', 'Passwords, cookies, Brave Rewards and wallet data'],
    storage: LOCAL_STORE,
    activation: ['Open brave://extensions and turn on Developer mode.', 'Click Load unpacked and pick the chrome-extension folder.'],
  },
  {
    id: 'filesystem',
    name: 'Filesystem',
    category: 'Local activity',
    purpose: 'Observe changes in explicitly selected project folders.',
    observes: 'Create, modify, delete and rename',
    mechanism: 'Watcher started and supervised by the API: whole disk on the Mac install (system and build folders ignored), your projects folder in Docker.',
    report: 'built',
    reportNote: 'Built. Starts automatically. On a Mac, Desktop, Documents and Downloads need a Files and Folders permission.',
    runs: 'both',
    events: [
      { type: 'created', description: 'A file was created.' },
      { type: 'modified', description: 'A file changed, with size delta.' },
      { type: 'deleted', description: 'A file was removed.' },
      { type: 'renamed', description: 'A file was moved or renamed.' },
    ],
    memory: ['Edits between a failure and a pass become the Resolution.', 'Corroborates editor saves; duplicates are dropped by hash.', 'Files later in the same commit are linked retroactively.'],
    permissions: ['macOS: Files and Folders access for Desktop, Documents, Downloads', 'Docker: read-only access to your projects folder'],
    collected: ['Path, event type, size delta, timestamp'],
    excluded: ['File contents', '.git, node_modules, editor swap files', 'Anything outside the selected folders'],
    storage: LOCAL_STORE,
    activation: ['Starts with GraphMemOS, nothing to do.', 'Docker: choose your projects folder during install.'],
  },
  {
    id: 'git',
    name: 'Git',
    category: 'Version control',
    purpose: 'Connect local activity to version-control history.',
    observes: 'Branches, commits, merges, push and pull',
    mechanism: 'Watcher that discovers repositories and reports new commits, started and supervised by the API.',
    report: 'built',
    reportNote: 'Built. Starts automatically; only commits made after it starts are recorded.',
    runs: 'both',
    events: [
      { type: 'branch_created', description: 'A branch was created.' },
      { type: 'branch_switched', description: 'The active branch changed.' },
      { type: 'commit_created', description: 'Hash, message and changed files.' },
      { type: 'merge', description: 'A merge commit.' },
      { type: 'push / pull', description: 'Remote sync, when the hook can observe it.' },
    ],
    memory: ['The commit message is the strongest signal for the episode Goal.', 'Commits close an episode and become its Result.', 'The branch is stored in the snapshot for restoration.'],
    permissions: ['Read access to your repositories'],
    collected: ['Commit hash, message, author time, changed file paths, branch'],
    excluded: ['Diff contents', 'Credentials and remote URLs with tokens'],
    storage: LOCAL_STORE,
    activation: ['Starts with GraphMemOS, nothing to do.'],
  },
  {
    id: 'github',
    name: 'GitHub',
    category: 'Remote repository',
    purpose: 'Connect local work to pull requests, issues and reviews.',
    observes: 'Pull requests, issues, reviews, merges',
    mechanism: 'Polls your GitHub activity through the GitHub CLI (gh) you are signed in to.',
    report: 'built',
    reportNote: 'Built, Mac install only. Needs the GitHub CLI and gh auth login, which the installer cannot do for you.',
    runs: 'mac',
    events: [
      { type: 'pull_request_opened', description: 'A PR was opened from a local branch.' },
      { type: 'pull_request_reviewed', description: 'A review was submitted.' },
      { type: 'pull_request_merged', description: 'A PR was merged.' },
      { type: 'issue_linked', description: 'An issue referenced by a commit or PR.' },
    ],
    memory: ['A PR links to the commit that closed an episode (PUBLISHED_AS).', 'Review comments can become follow-up Problems.', 'Issues give an episode a stated Goal.'],
    permissions: ['GitHub CLI installed and signed in (gh auth login)'],
    collected: ['Repository, PR and issue numbers, titles, states, timestamps, links'],
    excluded: ['Activity from before the watcher started', 'Access tokens in events, logs or memory'],
    storage: LOCAL_STORE,
    activation: ['Install the GitHub CLI.', 'Run gh auth login once.'],
  },
  {
    id: 'active_window',
    name: 'Active Window',
    category: 'System activity',
    purpose: 'Keep high-level application-switching context.',
    observes: 'Foreground app and switch times',
    mechanism: 'Watcher reporting which app and window has focus, started by the API on macOS.',
    report: 'built',
    reportNote: 'Built, Mac install only (Docker can’t see your windows). macOS asks for Automation access to System Events.',
    runs: 'mac',
    events: [
      { type: 'app_switched', description: 'Foreground application changed.' },
      { type: 'window_title_changed', description: 'Window title, when permitted and filtered.' },
    ],
    memory: ['Switches away and back mark interruptions inside an episode.', 'Helps place boundaries when the project changes.'],
    permissions: ['macOS: Automation access to System Events'],
    collected: ['Application name, timestamps', 'Window title only when enabled and filtered'],
    excluded: ['Screenshots and screen content', 'Titles from excluded apps (mail, chat, password managers)'],
    storage: LOCAL_STORE,
    activation: ['Approve the Automation prompt the first time.'],
  },
  {
    id: 'calendar',
    name: 'Calendar',
    category: 'Calendar',
    purpose: 'Relate sessions to meetings and interruptions.',
    observes: 'Event titles and time intervals',
    mechanism: 'Watcher reading meetings from the macOS Calendar app, started by the API.',
    report: 'built',
    reportNote: 'Built, Mac install only. macOS asks for Automation access to Calendar.',
    runs: 'mac',
    events: [
      { type: 'meeting_started', description: 'A scheduled event began.' },
      { type: 'meeting_ended', description: 'A scheduled event ended.' },
    ],
    memory: ['Meetings explain gaps inside an episode (INTERRUPTED).', 'Meeting titles can name a project or task.'],
    permissions: ['macOS: Automation access to Calendar'],
    collected: ['Event title, start and end'],
    excluded: ['Descriptions, attendees, locations and links', 'Calendars not selected'],
    storage: LOCAL_STORE,
    activation: ['Approve the Calendar prompt the first time.'],
  },
]

export const connectorById = Object.fromEntries(CONNECTORS.map((c) => [c.id, c])) as Record<ConnectorId, ConnectorSpec>

export const REPORT_STATUS_LABEL: Record<ReportStatus, string> = {
  built: 'Built',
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
