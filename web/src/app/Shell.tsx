import { useEffect, useState, type ReactNode } from 'react'
import { ArrowLeft, BookOpenText, Cable, History, LayoutGrid, Menu, MessageSquareText, Mic, Network, Pause, Play, Rows3, Settings2, ShieldCheck, X } from 'lucide-react'
import { DemoBadge, Wordmark, cx } from '../components/ui'
import { CONNECTORS } from '../lib/connectors'
import { navigate, wsHref, type WorkspacePage } from '../lib/router'
import { useStore } from '../lib/store'

export const NAV: { page: WorkspacePage; label: string; icon: typeof LayoutGrid }[] = [
  { page: 'overview', label: 'Overview', icon: LayoutGrid },
  { page: 'timeline', label: 'Memory Timeline', icon: Rows3 },
  { page: 'episodes', label: 'Episodic Memory', icon: BookOpenText },
  { page: 'graph', label: 'Knowledge Graph', icon: Network },
  { page: 'ask', label: 'Ask Your Memory', icon: MessageSquareText },
  { page: 'restore', label: 'Workspace Restoration', icon: History },
  { page: 'voice', label: 'Voice Commands', icon: Mic },
  { page: 'connectors', label: 'Connectors', icon: Cable },
  { page: 'settings', label: 'Settings', icon: Settings2 },
]

function Clock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(id)
  }, [])
  return <span className="tabular-nums">{now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
}

export function CaptureToggle({ compact }: { compact?: boolean }) {
  const { capturePaused, setCapturePaused, isDemo } = useStore()
  return (
    <button
      onClick={() => setCapturePaused(!capturePaused)}
      aria-pressed={capturePaused}
      title={isDemo ? 'Demo mode: this only changes the page state. No capture runs from a web page.' : 'The report’s API has no capture endpoint yet; this toggle is local to this page.'}
      className={cx('inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 font-mono text-[10.5px] uppercase tracking-[0.08em] transition-colors', capturePaused ? 'border-amber/40 text-amber hover:bg-amber-soft' : 'border-line-strong text-bone-dim hover:border-mist-dim')}
    >
      {capturePaused ? <Play size={11} /> : <Pause size={11} />}
      {compact ? (capturePaused ? 'Paused' : 'Pause') : capturePaused ? 'Capture paused · resume' : 'Pause capture'}
    </button>
  )
}

export function Shell({ page, children }: { page: WorkspacePage; children: ReactNode }) {
  const { settings, backend, isDemo, capturePaused, connectorPaused, reducedMotion } = useStore()
  const [open, setOpen] = useState(false)
  useEffect(() => setOpen(false), [page])
  const pausedCount = Object.values(connectorPaused).filter(Boolean).length

  const side = (
    <nav aria-label="Workspace" className="flex h-full flex-col">
      <div className="flex h-14 items-center justify-between border-b border-line px-4">
        <a href="#top" aria-label="GraphMemOS home">
          <Wordmark />
        </a>
        <button className="btn-quiet px-1.5 lg:hidden" onClick={() => setOpen(false)} aria-label="Close navigation">
          <X size={16} />
        </button>
      </div>
      <ul className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-3 scroll-thin">
        {NAV.map(({ page: p, label, icon: Icon }) => (
          <li key={p}>
            <a href={wsHref(p)} aria-current={p === page ? 'page' : undefined} className={cx('group relative flex items-center gap-3 rounded px-2.5 py-2 text-[13px] transition-colors', p === page ? 'bg-white/[0.05] text-bone' : 'text-mist hover:bg-white/[0.025] hover:text-bone')}>
              {p === page && <span className="absolute left-0 top-2 bottom-2 w-px bg-mem" />}
              <Icon size={15} className={p === page ? 'text-mem' : 'text-mist-dim group-hover:text-mist'} />
              {label}
            </a>
          </li>
        ))}
      </ul>
      <div className="border-t border-line p-3">
        <div className="rounded-sm border border-line px-3 py-2.5">
          <div className="flex items-center gap-2 text-[12px] text-bone-dim">
            <ShieldCheck size={13} className={capturePaused ? 'text-amber' : 'text-mem'} />
            {capturePaused ? 'Capture paused' : 'Local-first'}
          </div>
          <div className="mt-1 font-mono text-[10px] leading-relaxed text-mist-dim">
            Stored on this machine · mic off
            {pausedCount > 0 && ` · ${pausedCount} connector${pausedCount > 1 ? 's' : ''} paused`}
          </div>
        </div>
        <a href="#top" className="mt-2 flex items-center gap-2 px-1 py-1.5 text-[12px] text-mist hover:text-bone">
          <ArrowLeft size={13} /> Back to site
        </a>
      </div>
    </nav>
  )

  return (
    <div className={cx('min-h-screen bg-ink-0 lg:grid lg:grid-cols-[232px_1fr]', reducedMotion && 'reduce-motion')}>
      <aside className="sticky top-0 hidden h-screen border-r border-line bg-ink-1 lg:block">{side}</aside>
      {open && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <button className="absolute inset-0 bg-black/60" onClick={() => setOpen(false)} aria-label="Close navigation" />
          <aside className="absolute inset-y-0 left-0 w-[260px] border-r border-line bg-ink-1" style={{ paddingTop: 'env(safe-area-inset-top, 0px)', paddingLeft: 'env(safe-area-inset-left, 0px)' }}>
            {side}
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-col">
        <header className="sticky z-30 flex h-12 items-center gap-3 border-b border-line bg-ink-0/90 backdrop-blur-md gutter lg:!px-6" style={{ top: 'env(safe-area-inset-top, 0px)' }}>
          <button className="btn-quiet -ml-1.5 px-1.5 lg:hidden" onClick={() => setOpen(true)} aria-label="Open navigation">
            <Menu size={17} />
          </button>
          <span className="truncate text-[13px] text-bone lg:hidden">{NAV.find((n) => n.page === page)?.label}</span>
          <div className="ml-auto flex items-center gap-2 font-mono text-[10.5px] text-mist sm:gap-3 lg:ml-0">
            <button onClick={() => navigate(wsHref('settings'))} className="hidden items-center gap-1.5 rounded-sm border border-line px-2 py-1 hover:border-line-strong sm:inline-flex" title="Data source">
              {isDemo ? (
                <>
                  <span className="h-1.5 w-1.5 rounded-full bg-mint" /> DEMO DATA
                </>
              ) : (
                <>
                  <span className={cx('h-1.5 w-1.5 rounded-full', backend.state === 'online' ? 'bg-mem' : backend.state === 'checking' ? 'bg-amber' : 'bg-rust')} />
                  LIVE · {settings.baseUrl.replace(/^https?:\/\//, '')} · {backend.state}
                </>
              )}
            </button>
            <span className="hidden items-center gap-1.5 md:inline-flex">
              <Cable size={12} /> {CONNECTORS.length} sources
            </span>
            <span className="hidden items-center gap-1.5 md:inline-flex" title="The microphone is never opened automatically">
              <Mic size={12} /> off
            </span>
          </div>
          <div className="ml-auto flex items-center gap-3">
            <span className="hidden font-mono text-[10.5px] text-mist-dim sm:inline">
              <Clock />
            </span>
            <CaptureToggle compact />
          </div>
        </header>
        {isDemo && (
          <div className="gutter flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-[rgba(143,227,214,0.035)] py-2 text-[12px] lg:!px-6">
            <DemoBadge>Demo mode</DemoBadge>
            <span className="text-mist">Everything here is sample data from the report’s demonstration session. No backend is connected and nothing on this computer is being observed.</span>
            <a href={wsHref('settings')} className="text-mem hover:underline">
              Connect a backend
            </a>
          </div>
        )}
        <main className="gutter min-w-0 flex-1 py-8 lg:!px-8">{children}</main>
      </div>
    </div>
  )
}
