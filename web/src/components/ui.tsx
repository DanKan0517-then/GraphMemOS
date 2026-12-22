import type { ReactNode, SVGProps } from 'react'
import { AppWindow, CalendarDays, FolderTree, Mic, SquareTerminal } from 'lucide-react'
import type { ConnectionStatus } from '../lib/connectors'
import { STATUS_LABEL } from '../lib/connectors'
import type { SourceId } from '../lib/types'

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(' ')
}

/** Open ring with a recalled node: memory that closes back on itself. */
export function Logo({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path d="M19.4 7.2A8.5 8.5 0 1 0 20.5 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M12 12h8.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity=".55" />
      <circle cx="12" cy="12" r="2.1" fill="#63F5A6" />
      <circle cx="19.4" cy="7.2" r="1.7" fill="currentColor" />
      <circle cx="20.5" cy="12" r="1.7" fill="#63F5A6" />
    </svg>
  )
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cx('inline-flex items-center gap-2', className)}>
      <Logo className="text-bone" />
      <span className="text-[15px] font-semibold tracking-[-0.01em] text-bone">
        GraphMem<span className="text-mist">OS</span>
      </span>
    </span>
  )
}

// Monochrome source marks. Simplified, recognisable shapes; not official logos.
type IconProps = SVGProps<SVGSVGElement> & { size?: number }
const base = (size: number) => ({ width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true as const })

const VSCodeMark = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}>
    <path d="M17 3.5 21 5.5v13l-4 2-9.3-8.5L17 3.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M17 3.5v17M7.7 12 3.5 8.6l1.7-1.5L17 16.5M7.7 12l-4.2 3.4 1.7 1.5L17 7.5" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
  </svg>
)
const ChromeMark = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}>
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.5" />
    <circle cx="12" cy="12" r="3.4" stroke="currentColor" strokeWidth="1.5" />
    <path d="M12 8.6h8.4M9.1 13.7 4.9 6.4M14.9 13.7l-4.2 7.2" stroke="currentColor" strokeWidth="1.5" />
  </svg>
)
const BraveMark = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}>
    <path d="M8 3h8l2 2.2 2 .6-1 3.2.6 1.6L17 18.4 12 21l-5-2.6L4.4 10.6 5 9 4 5.8l2-.6L8 3Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M9.5 10.5 12 12l2.5-1.5M10 15.5l2 1.2 2-1.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
)
const GitMark = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}>
    <path d="M12 2.8 21.2 12 12 21.2 2.8 12 12 2.8Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <circle cx="12" cy="8.6" r="1.4" fill="currentColor" />
    <circle cx="12" cy="15.4" r="1.4" fill="currentColor" />
    <circle cx="15.4" cy="12" r="1.4" fill="currentColor" />
    <path d="M12 8.6v6.8M12 8.6l3.4 3.4" stroke="currentColor" strokeWidth="1.3" />
  </svg>
)
const GitHubMark = ({ size = 16, ...p }: IconProps) => (
  <svg {...base(size)} {...p}>
    <path d="M9 19.5c-4 1.3-4-2-5.6-2.5M14.6 21.5v-3.3a3 3 0 0 0-.8-2.2c2.7-.3 5.5-1.3 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.3 4.3 0 0 0-.1-3.2s-1-.3-3.4 1.3a11.6 11.6 0 0 0-6 0C6.1 3.3 5 3.6 5 3.6a4.3 4.3 0 0 0-.1 3.2 4.6 4.6 0 0 0-1.3 3.2c0 4.6 2.8 5.6 5.5 6a3 3 0 0 0-.8 2.2v3.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

export const SOURCE_NAME: Record<SourceId, string> = {
  terminal: 'Terminal',
  vscode: 'VS Code',
  chrome: 'Chrome',
  brave: 'Brave',
  filesystem: 'Filesystem',
  git: 'Git',
  github: 'GitHub',
  active_window: 'Active Window',
  calendar: 'Calendar',
  voice: 'Voice',
}

export function SourceIcon({ source, size = 15, className }: { source: SourceId; size?: number; className?: string }) {
  const props = { size, className, width: size, height: size, strokeWidth: 1.6 }
  switch (source) {
    case 'terminal':
      return <SquareTerminal {...props} aria-hidden />
    case 'vscode':
      return <VSCodeMark size={size} className={className} />
    case 'chrome':
      return <ChromeMark size={size} className={className} />
    case 'brave':
      return <BraveMark size={size} className={className} />
    case 'filesystem':
      return <FolderTree {...props} aria-hidden />
    case 'git':
      return <GitMark size={size} className={className} />
    case 'github':
      return <GitHubMark size={size} className={className} />
    case 'active_window':
      return <AppWindow {...props} aria-hidden />
    case 'calendar':
      return <CalendarDays {...props} aria-hidden />
    case 'voice':
      return <Mic {...props} aria-hidden />
  }
}

const STATUS_STYLE: Record<ConnectionStatus, string> = {
  connected: 'border-mem/35 text-mem bg-mem-soft',
  demo: 'border-mint/25 text-mint bg-[rgba(143,227,214,0.07)]',
  disconnected: 'border-line-strong text-mist bg-transparent',
  permission: 'border-amber/35 text-amber bg-amber-soft',
  error: 'border-rust/40 text-rust bg-rust-soft',
}

export function StatusPill({ status, paused, className }: { status: ConnectionStatus; paused?: boolean; className?: string }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-sm border px-1.5 py-[3px] font-mono text-[10.5px] uppercase tracking-[0.08em]', paused ? 'border-line-strong text-mist' : STATUS_STYLE[status], className)}>
      <span className={cx('h-1.5 w-1.5 rounded-full', paused ? 'bg-mist-dim' : status === 'connected' ? 'bg-mem' : status === 'demo' ? 'bg-mint' : status === 'permission' ? 'bg-amber' : status === 'error' ? 'bg-rust' : 'bg-mist-faint')} />
      {paused ? 'Paused' : STATUS_LABEL[status]}
    </span>
  )
}

export function DemoBadge({ children = 'Demo data', className }: { children?: ReactNode; className?: string }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-sm border border-dashed border-mint/35 px-1.5 py-[2px] font-mono text-[10px] uppercase tracking-[0.1em] text-mint/90', className)}>
      <span className="h-1 w-1 rounded-full bg-mint" />
      {children}
    </span>
  )
}

export function Tag({ children, tone = 'default', className }: { children: ReactNode; tone?: 'default' | 'mem' | 'amber' | 'rust' | 'mint'; className?: string }) {
  const t = {
    default: 'text-mist border-line-strong',
    mem: 'text-mem border-mem/30',
    amber: 'text-amber border-amber/30',
    rust: 'text-rust border-rust/35',
    mint: 'text-mint border-mint/30',
  }[tone]
  return <span className={cx('inline-flex items-center gap-1 rounded-sm border px-1.5 py-px font-mono text-[10.5px] uppercase tracking-[0.06em]', t, className)}>{children}</span>
}

export function Empty({ title, body, action }: { title: string; body: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-md border border-dashed border-line-strong px-6 py-10">
      <div className="label">Nothing here yet</div>
      <div className="font-display text-2xl text-bone">{title}</div>
      <p className="max-w-[52ch] text-sm text-mist">{body}</p>
      {action}
    </div>
  )
}

export function PageHeader({ eyebrow, title, children, aside }: { eyebrow: string; title: ReactNode; children?: ReactNode; aside?: ReactNode }) {
  return (
    <header className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0">
        <div className="label mb-2">{eyebrow}</div>
        <h1 className="font-display text-[34px] leading-[1.05] tracking-[-0.01em] text-bone md:text-[42px]">{title}</h1>
        {children && <p className="mt-3 max-w-[68ch] text-[14px] text-mist">{children}</p>}
      </div>
      {aside && <div className="flex shrink-0 flex-wrap items-center gap-2">{aside}</div>}
    </header>
  )
}

export function KV({ k, v, mono }: { k: string; v: ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[110px_1fr] gap-3 border-b border-line py-2 text-[13px] last:border-0">
      <dt className="label pt-0.5">{k}</dt>
      <dd className={cx('min-w-0 break-words text-bone-dim', mono && 'font-mono text-[12px]')}>{v}</dd>
    </div>
  )
}
