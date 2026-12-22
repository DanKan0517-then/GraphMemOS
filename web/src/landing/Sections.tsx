import { ArrowRight, ArrowUpRight } from 'lucide-react'
import { GraphExplorer } from '../components/GraphExplorer'
import { Logo, SourceIcon, Tag, cx } from '../components/ui'
import { CONNECTORS, REPORT_STATUS_LABEL } from '../lib/connectors'
import { demoGraph } from '../lib/demo'
import { wsHref } from '../lib/router'
import { useStore } from '../lib/store'

export function Explorer() {
  const { reducedMotion } = useStore()
  return (
    <section id="explorer" className="border-t border-line bg-ink-1">
      <div className="gutter mx-auto max-w-[1360px] py-24">
        <div className="mb-10 grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <div className="flex items-center gap-3">
              <span className="label">Memory explorer</span>
              <Tag tone="mint">Prototype · NetworkX</Tag>
            </div>
            <h2 className="mt-4 font-display text-[44px] leading-[1.02] tracking-[-0.015em] md:text-[56px]">The knowledge graph, explorable.</h2>
          </div>
          <div className="flex flex-col justify-end gap-3 text-[14.5px] text-bone-dim lg:col-span-4 lg:col-start-9">
            <p>Projects contain files. Episodes use artifacts. A failure is resolved by a change, the change is supported by the docs you read, and the episode is committed as a Git commit.</p>
            <p className="text-mist">Trace an episode, or pick two nodes to see the shortest path between them.</p>
          </div>
        </div>
        <GraphExplorer graph={demoGraph} variant="embed" demo reducedMotion={reducedMotion} initialSelected="out:fix" sourceNote="Sample graph built from the report’s demonstration session using the Table 4.10 schema. Dashed Brave, GitHub and Calendar nodes come from connectors added after the report." />
      </div>
    </section>
  )
}

export function ConnectorsSection() {
  const groups = Array.from(new Set(CONNECTORS.map((c) => c.category)))
  return (
    <section className="border-t border-line">
      <div className="gutter mx-auto max-w-[1360px] py-24">
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-6">
            <div className="label mb-4">Connectors</div>
            <h2 className="font-display text-[44px] leading-[1.02] tracking-[-0.015em] md:text-[56px]">Nine sources, one event stream.</h2>
          </div>
          <p className="self-end text-[14.5px] text-mist lg:col-span-5 lg:col-start-8">All nine are built in the GraphMemOS app, so editor, browser, terminal, repository, desktop and calendar context can meet in the same episode. Six run on both the Mac install and Docker; GitHub, Active Window and Calendar need the Mac install. The installer sets up the rest, with a few things left to you: loading the browser extension (three clicks), approving the macOS permission prompts, and signing in with the GitHub CLI (gh auth login) for GitHub. Terminal capture needs zsh or PowerShell; bash isn’t supported yet.</p>
        </div>
        <div className="mt-12 grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
          {CONNECTORS.map((c) => (
            <div key={c.id} className="flex flex-col gap-3 bg-ink-0 p-5">
              <div className="flex items-center gap-3">
                <span className={cx('flex h-8 w-8 items-center justify-center rounded border', c.report === 'not-in-report' ? 'border-dashed border-line-strong text-mist' : 'border-line-strong text-bone')}>
                  <SourceIcon source={c.id} size={16} />
                </span>
                <div className="min-w-0">
                  <div className="text-[14.5px] text-bone">{c.name}</div>
                  <div className="font-mono text-[10.5px] text-mist-dim">{c.category}</div>
                </div>
                <Tag tone={c.report === 'built' || c.report === 'real' ? 'mem' : c.report === 'scripted' ? 'mint' : 'default'} className="ml-auto">
                  {REPORT_STATUS_LABEL[c.report]}{c.runs === 'mac' ? ' · Mac only' : ''}
                </Tag>
              </div>
              <p className="text-[13px] text-bone-dim">{c.purpose}</p>
              <div className="mt-auto flex flex-wrap gap-1">
                {c.events.slice(0, 3).map((e) => (
                  <span key={e.type} className="rounded-sm bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10.5px] text-mist">
                    {e.type}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 font-mono text-[11px] text-mist-dim">
          <span>{groups.join(' · ')}</span>
          <a href={wsHref('connectors')} className="inline-flex items-center gap-1 text-mem hover:underline">
            Open the integrations page <ArrowRight size={12} />
          </a>
        </div>
      </div>
    </section>
  )
}

function Box({ title, sub, tone = 'default', className, children }: { title: string; sub?: string; tone?: 'default' | 'mem' | 'new'; className?: string; children?: React.ReactNode }) {
  return (
    <div className={cx('rounded-sm border px-3 py-2.5', tone === 'mem' ? 'border-mem/35 bg-mem-soft/40' : tone === 'new' ? 'border-dashed border-line-strong bg-ink-0' : 'border-line-strong bg-ink-0', className)}>
      <div className="text-[13px] text-bone">{title}</div>
      {sub && <div className="mt-0.5 font-mono text-[10.5px] text-mist">{sub}</div>}
      {children}
    </div>
  )
}

const Down = () => (
  <div className="flex justify-center py-1.5" aria-hidden>
    <span className="h-5 w-px bg-line-strong" />
  </div>
)

const STACK = [
  ['Connectors', 'Git (GitPython), filesystem (watchdog); VS Code and Chrome scripted', 'VS Code and Chrome extensions, Git hooks', 'mixed'],
  ['Backend', 'Python, FastAPI, asyncio event bus', 'Same', 'real'],
  ['Timeline store', 'SQLite', 'PostgreSQL', 'standin'],
  ['Graph store', 'NetworkX', 'Neo4j', 'standin'],
  ['Vector store', 'TF-IDF (scikit-learn)', 'Qdrant + Sentence-Transformers', 'standin'],
  ['Answer generation', 'Template, strictly grounded', 'Local LLM via Ollama, optional hosted API', 'standin'],
  ['Voice', 'Designed (Section 4.9)', 'faster-whisper / Vosk, rules + n-gram intents, offline TTS', 'planned'],
  ['Desktop UI', 'This web workspace (demo + API client)', 'Electron + React', 'planned'],
] as const

export function Architecture() {
  return (
    <section id="architecture" className="border-t border-line">
      <div className="gutter mx-auto max-w-[1360px] py-24">
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-6">
            <div className="label mb-4">Architecture</div>
            <h2 className="font-display text-[44px] leading-[1.02] tracking-[-0.015em] md:text-[56px]">One write path, three stores, one read path.</h2>
          </div>
          <p className="self-end text-[14.5px] text-mist lg:col-span-5 lg:col-start-8">The timeline is the system of record; the graph and vector stores can be rebuilt from it. Every store sits behind an interface, so each prototype stand-in is a one-file swap for its production counterpart.</p>
        </div>

        <div className="mt-12 grid gap-10 lg:grid-cols-12">
          {/* Diagram */}
          <div className="overflow-x-auto rounded-md border border-line bg-ink-1 p-5 scroll-thin lg:col-span-7">
            <div className="min-w-[520px]">
              <div className="label mb-2">Connectors</div>
              <div className="grid grid-cols-5 gap-1.5">
                {CONNECTORS.map((c) => (
                  <div key={c.id} className={cx('flex items-center gap-1.5 rounded-sm border px-2 py-1.5', c.report === 'not-in-report' ? 'border-dashed border-line text-mist' : 'border-line-strong text-bone-dim')}>
                    <SourceIcon source={c.id} size={12} />
                    <span className="truncate text-[11px]">{c.name}</span>
                  </div>
                ))}
                <div className="flex items-center gap-1.5 rounded-sm border border-dashed border-line px-2 py-1.5 text-mist">
                  <SourceIcon source="voice" size={12} />
                  <span className="text-[11px]">Voice</span>
                </div>
              </div>
              <Down />
              <Box title="Activity Collector + Event Bus" sub="asyncio queue · timestamps and buffers every event" />
              <Down />
              <Box title="Event Normalizer" sub="schema mapping · de-dup by stable hash · secret and PII scrub" />
              <Down />
              <Box title="Memory Formation Engine" sub="composite episode score · Goal / Problem / Resolution / Result · snapshot" tone="mem" />
              <Down />
              <div className="grid grid-cols-3 gap-2">
                <Box title="Timeline" sub="SQLite → PostgreSQL" />
                <Box title="Graph" sub="NetworkX → Neo4j" />
                <Box title="Vector" sub="TF-IDF → Qdrant" />
              </div>
              <Down />
              <Box title="Reasoning Engine" sub="plan → graph traversal + vector search + temporal fetch → grounded context" tone="mem" />
              <Down />
              <div className="grid grid-cols-3 gap-2">
                <Box title="LLM layer" sub="answers from context only" />
                <Box title="Voice router" sub="designed" tone="new" />
                <Box title="Restoration" sub="git · code -g · tabs · cwd" />
              </div>
              <Down />
              <Box title="Desktop / Web UI" sub="chat · timeline · graph · restore · mic" />
            </div>
          </div>

          {/* Stack table */}
          <div className="min-w-0 lg:col-span-5">
            <div className="label mb-3">Prototype versus production target</div>
            <div className="overflow-x-auto scroll-thin">
              <table className="w-full min-w-[440px] text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-line-strong">
                    <th className="label py-2 pr-3 font-normal">Layer</th>
                    <th className="label py-2 pr-3 font-normal">Current build</th>
                    <th className="label py-2 font-normal">Target</th>
                  </tr>
                </thead>
                <tbody>
                  {STACK.map(([layer, now, target, kind]) => (
                    <tr key={layer} className="border-b border-line align-top">
                      <td className="py-2.5 pr-3 text-bone">{layer}</td>
                      <td className="py-2.5 pr-3 text-bone-dim">
                        {now}
                        <div className="mt-1">
                          <Tag tone={kind === 'real' ? 'mem' : kind === 'planned' ? 'default' : kind === 'mixed' ? 'mint' : 'amber'}>{kind === 'standin' ? 'stand-in' : kind}</Tag>
                        </div>
                      </td>
                      <td className="py-2.5 text-mist">{target}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-4 text-[12.5px] text-mist">Source: report Tables 4.8 and 5.1. The prototype’s data is real: the demo creates a real Git repository and real files, and the watchdog observer and GitPython reader pick the events up from disk.</p>
          </div>
        </div>
      </div>
    </section>
  )
}

const ENDPOINTS = [
  ['POST', '/run-demo-session', 'Runs the Table 1.1 session through the full pipeline', 'Implemented'],
  ['POST', '/ask', 'Answers a natural-language question about past work', 'Implemented'],
  ['GET', '/episodes', 'Lists episodes with goal, problem, resolution, result', 'Implemented'],
  ['POST', '/restore/{episode_id}', 'Issues restoration actions for an episode’s snapshot', 'In progress'],
  ['POST', '/voice/text', 'Handles a typed or pre-transcribed command', 'Planned'],
  ['POST', '/voice/audio', 'Accepts 16 kHz mono WAV, transcribes and handles it', 'Planned'],
  ['GET', '/voice/apps', 'Lists launchable applications and spoken names', 'Planned'],
  ['GET', '/voice/help', 'Returns the spoken command list', 'Planned'],
] as const

const STATUS_ROWS = [
  ['Real event capture (Git, filesystem)', 'Shown', 'Demo session on a real repository'],
  ['Episode segmentation', 'Shown on one session', 'One correct boundary (Table 6.1)'],
  ['Goal / problem / resolution inference', 'Shown on one session', 'Problem and resolution recovered'],
  ['Grounded question answering', 'Shown, one known gap', 'Stopword-only questions fail with TF-IDF'],
  ['Workspace restoration', 'In progress', 'Snapshot stored; restore endpoint being built'],
  ['Voice assistant', 'Designed and specified', 'Acceptance script in Table 6.3'],
  ['Benchmark metrics', 'Planned', 'Protocol in Appendix 5'],
] as const

export function Docs() {
  return (
    <section id="docs" className="border-t border-line bg-ink-1">
      <div className="gutter mx-auto max-w-[1360px] py-24">
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-6">
            <div className="label mb-4">Documentation</div>
            <h2 className="font-display text-[44px] leading-[1.02] tracking-[-0.015em] md:text-[56px]">Run it against your own backend.</h2>
          </div>
          <p className="self-end text-[14.5px] text-mist lg:col-span-5 lg:col-start-8">The workspace opens in demo mode with labelled sample data. Switch to live mode in Settings and point it at the FastAPI service; only endpoints the backend actually exposes are used.</p>
        </div>

        <div className="mt-12 grid gap-10 lg:grid-cols-12">
          <div className="min-w-0 lg:col-span-7">
            <div className="label mb-3">Service API · report Table 5.2</div>
            <div className="overflow-x-auto rounded-md border border-line scroll-thin">
              <table className="w-full min-w-[560px] text-left text-[12.5px]">
                <tbody>
                  {ENDPOINTS.map(([m, p, d, s]) => (
                    <tr key={p} className="border-b border-line last:border-0">
                      <td className="w-14 px-3 py-2.5 font-mono text-[11px] text-mist">{m}</td>
                      <td className="px-3 py-2.5 font-mono text-[12px] text-bone">{p}</td>
                      <td className="px-3 py-2.5 text-mist">{d}</td>
                      <td className="px-3 py-2.5 text-right">
                        <Tag tone={s === 'Implemented' ? 'mem' : s === 'In progress' ? 'amber' : 'default'}>{s}</Tag>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-6 overflow-hidden rounded-md border border-line bg-ink-0">
              <div className="border-b border-line px-4 py-2 font-mono text-[11px] text-mist">POST /ask · Appendix 3</div>
              <pre className="overflow-x-auto p-4 font-mono text-[12px] leading-relaxed text-bone-dim scroll-thin">{`request : { "question": "why did I change database.py?" }
response: { "answer": "...", "evidence": ["ep-001"],
            "artifacts": [ {"kind":"file","name":"database.py", ...} ] }`}</pre>
            </div>
          </div>
          <div className="min-w-0 lg:col-span-5">
            <div className="label mb-3">Set up a machine · Section 5.11</div>
            <ol className="flex flex-col">
              {[
                ['Start the stores', 'One Docker Compose file runs PostgreSQL, Neo4j and Qdrant on localhost. Demo mode needs none of them.'],
                ['Start the backend', 'Install the Python package and run the API on 127.0.0.1:8765, or use the one-line installer below.'],
                ['Install connectors', 'Load the VS Code and Chrome extensions and point them at the backend.'],
                ['Pick a speech model', 'Choose Whisper base.en or Vosk in settings; it downloads once and stays local.'],
              ].map(([t, d], i) => (
                <li key={t} className="grid grid-cols-[28px_1fr] gap-3 border-b border-line py-3.5 last:border-0">
                  <span className="font-mono text-[11px] text-mem">{String(i + 1).padStart(2, '0')}</span>
                  <div>
                    <div className="text-[14px] text-bone">{t}</div>
                    <div className="mt-0.5 text-[13px] text-mist">{d}</div>
                  </div>
                </li>
              ))}
            </ol>
            <div className="mt-6 rounded-md border border-line bg-ink-0 p-4">
              <div className="label mb-2">Browser access</div>
              <p className="text-[12.5px] text-mist">To use live mode from this page, the backend must allow its origin with FastAPI’s CORSMiddleware. Pages served over HTTPS may also be blocked from calling http://127.0.0.1; run the workspace locally with <span className="font-mono text-bone-dim">npm run dev</span> in that case.</p>
            </div>
          </div>
        </div>

        <div className="mt-16">
          <div className="label mb-3">What has been shown and what remains · report Table 6.6</div>
          <div className="overflow-x-auto rounded-md border border-line scroll-thin">
            <table className="w-full min-w-[600px] text-left text-[13px]">
              <thead>
                <tr className="border-b border-line-strong bg-ink-0">
                  <th className="label px-4 py-2.5 font-normal">Area</th>
                  <th className="label px-4 py-2.5 font-normal">Status</th>
                  <th className="label px-4 py-2.5 font-normal">Evidence</th>
                </tr>
              </thead>
              <tbody>
                {STATUS_ROWS.map(([a, s, e]) => (
                  <tr key={a} className="border-b border-line last:border-0">
                    <td className="px-4 py-2.5 text-bone">{a}</td>
                    <td className="px-4 py-2.5">
                      <Tag tone={s.startsWith('Shown') ? 'mem' : s === 'In progress' ? 'amber' : 'default'}>{s}</Tag>
                    </td>
                    <td className="px-4 py-2.5 text-mist">{e}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  )
}

export function Footer() {
  return (
    <footer className="border-t border-line">
      <div className="gutter mx-auto flex max-w-[1360px] flex-col gap-8 py-14 md:flex-row md:items-end md:justify-between">
        <div className="max-w-[56ch]">
          <Logo size={28} className="text-bone" />
          <p className="mt-5 font-display text-[30px] leading-tight text-bone">Every tool remembers an action. GraphMemOS connects the actions into a story.</p>
          <p className="mt-4 text-[12.5px] text-mist">GraphMemOS: A Graph-Based Episodic Memory and Cognitive Workspace for Context-Aware AI. B.Tech final-year project, School of Computer Science and Engineering, VIT Chennai, 2026.</p>
        </div>
        <div className="flex flex-col items-start gap-3 md:items-end">
          <a href={wsHref('overview')} className="btn-primary px-4 py-2.5">
            Launch Workspace <ArrowUpRight size={15} />
          </a>
          <span className="font-mono text-[10.5px] text-mist-dim">Neha Lakshme · Dhanushkanth Balasubramanian · Sowshitha Raguru</span>
        </div>
      </div>
    </footer>
  )
}
