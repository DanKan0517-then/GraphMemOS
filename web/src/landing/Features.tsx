import type { ReactNode } from 'react'
import { ArrowRight, FileCode2, GitBranch, Globe, Mic, ShieldCheck, SquareTerminal } from 'lucide-react'
import { Tag, cx } from '../components/ui'
import { demo } from '../lib/demo'
import { clock, dayLabel } from '../lib/format'
import { wsHref } from '../lib/router'

type Status = 'Prototype' | 'In progress' | 'Designed' | 'Implemented'
const TONE: Record<Status, 'mem' | 'amber' | 'default' | 'mint'> = { Implemented: 'mem', Prototype: 'mint', 'In progress': 'amber', Designed: 'default' }

function Feature({ id, index, title, status, statusNote, children, visual, flip }: { id?: string; index: string; title: string; status: Status; statusNote: string; children: ReactNode; visual: ReactNode; flip?: boolean }) {
  return (
    <div id={id} className="grid gap-10 border-t border-line py-16 lg:grid-cols-12 lg:gap-14">
      <div className={cx('lg:col-span-4', flip && 'lg:order-2 lg:col-start-9')}>
        <div className="flex items-center gap-3">
          <span className="font-mono text-[11px] text-mist-dim">{index}</span>
          <Tag tone={TONE[status]}>{status}</Tag>
        </div>
        <h3 className="mt-4 font-display text-[36px] leading-[1.05] text-bone">{title}</h3>
        <div className="mt-4 flex flex-col gap-3 text-[14.5px] text-bone-dim">{children}</div>
        <p className="mt-5 border-l border-line-strong pl-3 font-mono text-[11px] leading-relaxed text-mist">{statusNote}</p>
      </div>
      <div className={cx('min-w-0 lg:col-span-8', flip && 'lg:order-1 lg:col-span-8 lg:col-start-1')}>{visual}</div>
    </div>
  )
}

function EpisodeRail() {
  return (
    <div className="relative rounded-md border border-line bg-ink-1 p-5 md:p-7">
      <ol className="flex flex-col gap-7">
        {demo.episodes.map((ep, i) => (
          <li key={ep.id} className="relative grid grid-cols-[22px_1fr] gap-4">
            {i < demo.episodes.length - 1 && <span aria-hidden className="absolute -bottom-7 left-[10.5px] top-5 w-px bg-line-strong" />}
            <span className={cx('relative z-10 mt-1 h-[11px] w-[11px] justify-self-center rounded-full border', ep.inProgress ? 'border-amber bg-ink-1' : ep.problem ? 'border-mem bg-mem' : 'border-mist bg-ink-1')} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="font-mono text-[11px] text-mist">
                  {dayLabel(ep.start)} · {clock(ep.start)}
                  {ep.end !== ep.start && `–${clock(ep.end)}`}
                </span>
                <span className="font-mono text-[10.5px] text-mist-dim">{ep.id}</span>
                {ep.inProgress && <Tag tone="amber">in progress</Tag>}
              </div>
              <div className="mt-1 text-[16px] text-bone">{ep.goal}</div>
              {ep.problem && (
                <dl className="mt-3 grid gap-x-6 gap-y-2 text-[12.5px] sm:grid-cols-2">
                  {(
                    [
                      ['Problem', ep.problem, 'text-rust'],
                      ['Resolution', ep.resolution, 'text-mem'],
                      ['Result', ep.result, 'text-amber'],
                    ] as const
                  ).map(([k, v, c]) => (
                    <div key={k} className="min-w-0">
                      <dt className={cx('label', c)}>{k}</dt>
                      <dd className="mt-0.5 text-bone-dim">{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-6 font-mono text-[10.5px] text-mist-dim">Sample episodes. ep-001 and ep-002 are the report’s demonstration result (Table 6.1).</div>
    </div>
  )
}

function RetrievalMock() {
  return (
    <div className="grid gap-px overflow-hidden rounded-md border border-line bg-line md:grid-cols-[1fr_260px]">
      <div className="flex flex-col gap-5 bg-ink-1 p-5 md:p-6">
        <div className="self-end rounded-md bg-ink-3 px-3.5 py-2 text-[14px] text-bone">Why did I change database.py?</div>
        <div className="max-w-[60ch]">
          <div className="label mb-2 text-mem">Grounded answer</div>
          <p className="text-[14.5px] text-bone">
            You changed database.py while implementing JWT authentication for the shop API. Tests had failed with a refused database connection during token validation<sup className="ml-0.5 font-mono text-[10px] text-mem">1</sup>. You fixed the connection pool settings after reading the PostgreSQL connection docs<sup className="ml-0.5 font-mono text-[10px] text-mem">2</sup>.
          </p>
        </div>
        <div className="border-t border-line pt-5">
          <div className="self-end text-right">
            <span className="inline-block rounded-md bg-ink-3 px-3.5 py-2 text-[14px] text-bone">What was I doing?</span>
          </div>
          <div className="mt-4 max-w-[60ch]">
            <div className="label mb-2 text-amber">Not enough evidence</div>
            <p className="text-[13.5px] text-bone-dim">Every word in this question is a stopword, so the prototype’s TF-IDF stand-in scores 0.0 for every episode. The answer says so instead of guessing. The voice design routes this question down the temporal path instead.</p>
          </div>
        </div>
      </div>
      <aside className="flex flex-col gap-3 bg-ink-0 p-5">
        <div className="label">Evidence</div>
        {[
          ['1', 'ep-001 · Outcome', 'test_run failed · 3 failed', 'vscode'],
          ['2', 'ep-001 · READ_TO_FIX', 'PostgreSQL libpq docs', 'chrome'],
          ['', 'ep-001 · CHANGED', 'app/database.py:17:5', 'filesystem'],
        ].map(([n, a, b]) => (
          <div key={a + b} className="rounded-sm border border-line px-3 py-2">
            <div className="flex items-center gap-2 font-mono text-[10.5px] text-mist">
              {n && <span className="text-mem">[{n}]</span>}
              {a}
            </div>
            <div className="mt-0.5 text-[12.5px] text-bone-dim">{b}</div>
          </div>
        ))}
        <p className="mt-auto font-mono text-[10.5px] leading-relaxed text-mist-dim">Behaviour from report Table 6.2. Answers are assembled from retrieved fields, so every sentence traces to a record.</p>
      </aside>
    </div>
  )
}

function RestoreMock() {
  return (
    <div className="overflow-hidden rounded-md border border-line bg-ink-1">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 text-[12px]">
        <span className="font-mono text-mist">Snapshot · ep-001 · {clock(demo.episodes[0].end)}</span>
        <span className="ml-auto flex items-center gap-1.5 font-mono text-[11px] text-amber">
          <GitBranch size={13} /> feature/jwt-auth
        </span>
      </div>
      <div className="grid md:grid-cols-[1.3fr_1fr]">
        <div className="border-b border-line md:border-b-0 md:border-r">
          <div className="flex items-center gap-2 border-b border-line bg-ink-0 px-3 py-1.5 font-mono text-[11px]">
            <FileCode2 size={12} className="text-mint" />
            <span className="text-bone">database.py</span>
            <span className="text-mist-dim">app/</span>
          </div>
          <pre className="overflow-x-auto py-3 font-mono text-[12px] leading-[1.7] scroll-thin">
            {[
              [14, 'POOL_TIMEOUT = 30'],
              [15, ''],
              [16, 'async def init_pool():'],
              [17, '    return await asyncpg.create_pool('],
              [18, '        dsn=settings.database_url, min_size=1, max_size=10,'],
              [19, '        timeout=POOL_TIMEOUT)'],
            ].map(([n, code]) => (
              <div key={n} className={cx('flex gap-4 px-3', n === 17 && 'bg-mem-soft')}>
                <span className={cx('w-6 shrink-0 text-right', n === 17 ? 'text-mem' : 'text-mist-faint')}>{n}</span>
                <span className="whitespace-pre text-bone-dim">
                  {n === 17 ? (
                    <>
                      {'    '}
                      <span className="border-l-2 border-mem" />
                      {String(code).trimStart()}
                    </>
                  ) : (
                    code
                  )}
                </span>
              </div>
            ))}
          </pre>
          <div className="border-t border-line px-3 py-1.5 font-mono text-[10.5px] text-mist-dim">Cursor restored to 17:5 · illustrative file contents</div>
        </div>
        <div className="flex flex-col">
          <div className="border-b border-line p-3">
            <div className="label mb-2 flex items-center gap-1.5">
              <Globe size={12} /> Browser tabs
            </div>
            {demo.episodes[0].snapshot!.tabs.map((t) => (
              <div key={t.url} className="truncate border-b border-line py-1.5 text-[12.5px] text-bone-dim last:border-0">
                {t.title}
              </div>
            ))}
          </div>
          <div className="p-3">
            <div className="label mb-2 flex items-center gap-1.5">
              <SquareTerminal size={12} /> Terminal
            </div>
            <div className="font-mono text-[12px] text-bone-dim">
              <span className="text-mem">~/shopapi</span> <span className="text-mist">(feature/jwt-auth)</span> $<span className="ml-1 inline-block h-3.5 w-1.5 translate-y-0.5 bg-bone-dim" />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function VoiceMock() {
  return (
    <div className="grid gap-px overflow-hidden rounded-md border border-line bg-line md:grid-cols-[240px_1fr]">
      <div className="flex flex-col items-center justify-center gap-4 bg-ink-1 p-8">
        <div className="relative flex h-24 w-24 items-center justify-center rounded-full border border-line-strong">
          <div className="absolute inset-2 rounded-full border border-mem/20" />
          <Mic size={26} className="text-bone" />
        </div>
        <div className="text-center">
          <div className="text-[13px] text-bone">Hold to talk</div>
          <div className="mt-1 font-mono text-[10.5px] text-mist">mic opens only while held</div>
        </div>
      </div>
      <div className="bg-ink-0 p-5">
        <div className="label mb-3">Commands from the design (Table 4.5)</div>
        <ul className="grid gap-x-6 sm:grid-cols-2">
          {[
            ['open auth.py', 'OPEN'],
            ['open VS Code', 'OPEN · app'],
            ['what did I work on yesterday?', 'ASK_ACTIVITY'],
            ['why did I change database dot py?', 'ASK_WHY'],
            ['what docs did I use for JWT?', 'ASK_SOURCE'],
            ['take me back to six o’clock', 'RESTORE'],
            ['where did I stop?', 'RESUME'],
            ['pause recording', 'PAUSE'],
          ].map(([c, i]) => (
            <li key={c} className="flex items-baseline justify-between gap-3 border-b border-line py-2 text-[13px]">
              <span className="text-bone-dim">“{c}”</span>
              <span className="shrink-0 font-mono text-[10px] text-mem/80">{i}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function PrivacyMock() {
  return (
    <div className="grid gap-px overflow-hidden rounded-md border border-line bg-line md:grid-cols-2">
      <div className="bg-ink-1 p-5">
        <div className="label mb-3 text-mem">Captured, after filtering</div>
        <ul className="flex flex-col gap-2 text-[13.5px] text-bone-dim">
          {['File paths, line and column', 'Page titles and URLs, minus excluded domains', 'Commit hashes, messages and changed paths', 'Command lines with secrets scrubbed', 'Voice transcripts, as ordinary events'].map((x) => (
            <li key={x} className="flex gap-2.5">
              <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-mem" />
              {x}
            </li>
          ))}
        </ul>
      </div>
      <div className="bg-ink-0 p-5">
        <div className="label mb-3">Never captured</div>
        <ul className="flex flex-col gap-2 text-[13.5px] text-mist">
          {['Screenshots or screen recording', 'Keystrokes, file contents, page contents', 'Passwords, cookies, tokens, API keys', 'Raw audio (held in memory only while transcribing)', 'Folders and apps you have not allow-listed'].map((x) => (
            <li key={x} className="flex gap-2.5">
              <span className="mt-[9px] h-px w-2 shrink-0 bg-mist-dim" />
              {x}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 bg-ink-1 px-5 py-3 md:col-span-2">
        <ShieldCheck size={15} className="text-mem" />
        {['Stores bind to 127.0.0.1', 'Pause capture by toggle or voice', 'Delete any episode or the whole store', 'Hosted LLM only if you opt in'].map((x) => (
          <span key={x} className="font-mono text-[11px] text-mist">
            {x}
          </span>
        ))}
      </div>
    </div>
  )
}

export function Features() {
  return (
    <section className="border-t border-line">
      <div className="gutter mx-auto max-w-[1360px] pt-24">
        <div className="grid gap-6 pb-10 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <div className="label mb-4">Capabilities</div>
            <h2 className="font-display text-[44px] leading-[1.02] tracking-[-0.015em] md:text-[56px]">GraphMemOS does not merely remember files. It remembers the story behind your work.</h2>
          </div>
          <p className="self-end text-[14px] text-mist lg:col-span-4 lg:col-start-9">Each capability is labelled with its status in the project report, so you can see what runs today and what is designed but not yet built.</p>
        </div>

        <Feature index="A" title="Episodic memory" status="Prototype" statusNote="Real segmentation on Git and filesystem activity; rule-based Goal/Problem/Resolution/Result inference. An LLM prompt is the planned replacement." visual={<EpisodeRail />}>
          <p>Related events become one episode with four fields: what you were trying to do, what got in the way, how you fixed it, and what happened next.</p>
          <p className="text-mist">A three-hour gap with no shared files or commit starts a new episode. A five-minute meeting inside a task does not.</p>
        </Feature>

        <Feature index="B" title="Context-aware retrieval" status="Prototype" statusNote="TF-IDF stands in for Sentence-Transformer embeddings; answers use a strictly grounded template instead of an LLM." visual={<RetrievalMock />} flip>
          <p>Ask in plain language. The answer cites the episode, events and pages it came from.</p>
          <p className="text-mist">When retrieval finds nothing relevant, GraphMemOS says it does not have the evidence. It never fills the gap with a plausible guess.</p>
        </Feature>

        <Feature index="C" title="Workspace restoration" status="In progress" statusNote="Snapshots are stored per episode. POST /restore/{episode_id} is being built (report Table 5.2)." visual={<RestoreMock />}>
          <p>Every episode keeps a snapshot: open file and cursor, browser tabs, terminal directory and Git branch.</p>
          <p className="text-mist">“Take me back to 6 PM” finds the episode covering that moment and reopens it where you left off.</p>
        </Feature>

        <Feature index="D" title="Voice commands" status="Designed" statusNote="Speech-to-text, intent parsing, entity resolution and spoken replies are fully specified; integration is scheduled for weeks 13–16." visual={<VoiceMock />} flip>
          <p>Push to talk, speak, release. Spoken names resolve against what you have actually touched, so “database dot pie” finds database.py.</p>
          <p className="text-mist">The microphone never opens on its own, and forgetting an episode always needs a spoken yes.</p>
        </Feature>

        <Feature index="E" title="Local-first privacy" status="Implemented" statusNote="The event bus scrubs secrets and PII before storage in the prototype. Capture controls and exclusions are part of the design." visual={<PrivacyMock />}>
          <p>Semantic events only, stored on your machine, behind explicit allow-lists.</p>
          <p className="text-mist">You can see which connectors are active and pause everything at once.</p>
        </Feature>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line py-10">
          <p className="font-display text-[26px] text-bone">See all of it working on sample data.</p>
          <a href={wsHref('overview')} className="btn-primary px-4 py-2.5">
            Launch Workspace <ArrowRight size={15} />
          </a>
        </div>
      </div>
    </section>
  )
}
