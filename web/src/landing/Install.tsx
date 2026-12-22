import { useState } from 'react'
import { Apple, Check, Copy, Monitor, Terminal } from 'lucide-react'
import { Tag, cx } from '../components/ui'

type OS = 'mac' | 'windows' | 'linux'

const origin = typeof window !== 'undefined' ? window.location.origin : ''

const OPTIONS: Record<OS, { label: string; icon: typeof Apple; shell: string; cmd: string; script: string; needs: string; steps: string[]; note: string }> = {
  mac: {
    label: 'macOS',
    icon: Apple,
    shell: 'Terminal',
    cmd: `curl -fsSL ${origin}/install.sh | sh`,
    script: '/install.sh',
    needs: 'macOS with an internet connection. Everything else is installed for you.',
    steps: [
      'Installs Xcode Command Line Tools if missing (git, Python, Swift)',
      'Downloads GraphMemOS into ~/GraphMemOS',
      'Creates a Python environment and installs every requirement',
      'Asks for an optional free Groq key, and builds on-device speech recognition',
      'Starts the memory service and the file, Git, GitHub, active-window and Calendar watchers at login',
      'Connects VS Code and your zsh terminal, and adds the “Hi Gem” voice agent',
      'Opens your dashboard at 127.0.0.1:8765/app',
    ],
    note: 'Prefer Docker on a Mac? Run the same command with  sh -s -- --docker',
  },
  windows: {
    label: 'Windows',
    icon: Monitor,
    shell: 'PowerShell',
    cmd: `irm ${origin}/install.ps1 | iex`,
    script: '/install.ps1',
    needs: 'Windows 10 or 11. Docker Desktop is installed with winget if you don’t have it.',
    steps: [
      'Installs Docker Desktop if missing, and starts it',
      'Downloads the GraphMemOS compose file into your home folder',
      'Asks for an optional free Groq key and writes it, your time zone and projects folder into .env',
      'Pulls the published GraphMemOS image and starts it, with file and Git watchers on your projects folder',
      'Connects VS Code and your PowerShell terminal',
      'Asks whether to turn on the “Hi Gem” voice agent. It stays off unless you say yes, and runs in the tray with Windows’ on-device speech',
      'Opens your dashboard at 127.0.0.1:8765/app',
    ],
    note: '“Hi Gem” can answer questions and pause recording on Windows. Opening apps and typing into them needs the native macOS install.',
  },
  linux: {
    label: 'Linux',
    icon: Terminal,
    shell: 'Terminal',
    cmd: `curl -fsSL ${origin}/install.sh | sh`,
    script: '/install.sh',
    needs: 'Docker Engine or Docker Desktop, running.',
    steps: [
      'Downloads the GraphMemOS compose file into ~/GraphMemOS',
      'Asks for an optional free Groq key and writes it, your time zone and projects folder into .env',
      'Pulls the published GraphMemOS image and starts it, with file and Git watchers on your projects folder',
      'Connects VS Code, and your terminal if you use zsh',
      'Opens your dashboard at 127.0.0.1:8765/app',
    ],
    note: 'The “Hi Gem” voice agent runs on macOS and Windows, and desktop control on macOS only.',
  },
}

function detectOS(): OS {
  const p = (typeof navigator !== 'undefined' ? navigator.userAgent : '').toLowerCase()
  if (p.includes('win')) return 'windows'
  if (p.includes('linux') && !p.includes('android')) return 'linux'
  return 'mac'
}

export function Install() {
  const [os, setOs] = useState<OS>(detectOS)
  const [copied, setCopied] = useState(false)
  const o = OPTIONS[os]

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(o.cmd)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      /* clipboard blocked: the command stays selectable */
    }
  }

  return (
    <section id="install" className="border-t border-line bg-ink-1">
      <div className="gutter mx-auto max-w-[1360px] py-24">
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <div className="flex items-center gap-3">
              <span className="label">Install</span>
              <Tag tone="mem">One command</Tag>
            </div>
            <h2 className="mt-4 font-display text-[44px] leading-[1.02] tracking-[-0.015em] md:text-[56px]">Run it on your own machine.</h2>
          </div>
          <div className="flex flex-col justify-end gap-3 text-[14.5px] text-bone-dim lg:col-span-4 lg:col-start-9">
            <p>This page runs on sample data. To build a memory of your own work, install GraphMemOS on your computer. Paste one line and the installer sets up everything it needs.</p>
            <p className="text-mist">Your activity stays on your computer. The service listens only on 127.0.0.1.</p>
            <p className="text-mist">
              AI answers, multi-step commands and Whisper speech use your own Groq key, which is free at{' '}
              <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer" className="text-bone-dim underline decoration-line-strong underline-offset-4 hover:text-bone">console.groq.com/keys</a>. Without one, GraphMemOS still works with rule-based answers and on-device speech.
            </p>
          </div>
        </div>

        <div className="mt-12 overflow-hidden rounded-md border border-line bg-ink-0">
          <div role="tablist" aria-label="Operating system" className="flex border-b border-line">
            {(Object.keys(OPTIONS) as OS[]).map((k) => {
              const Icon = OPTIONS[k].icon
              return (
                <button
                  key={k}
                  role="tab"
                  aria-selected={os === k}
                  onClick={() => setOs(k)}
                  className={cx('flex items-center gap-2 border-r border-line px-5 py-3 text-[13.5px] transition-colors', os === k ? 'bg-ink-1 text-bone' : 'text-mist hover:text-bone')}
                >
                  <Icon size={15} /> {OPTIONS[k].label}
                </button>
              )
            })}
          </div>

          <div className="p-5 md:p-7">
            <div className="label mb-2">Paste into {o.shell}</div>
            <div className="flex items-stretch overflow-hidden rounded border border-line-strong">
              <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap px-4 py-3.5 font-mono text-[13.5px] text-bone scroll-thin">
                <span className="select-none text-mist-dim">{os === 'windows' ? 'PS> ' : '$ '}</span>
                {o.cmd}
              </code>
              <button onClick={copy} className="flex shrink-0 items-center gap-1.5 border-l border-line-strong px-4 text-[13px] text-bone-dim transition-colors hover:text-bone" aria-label="Copy command">
                {copied ? <Check size={14} className="text-mem" /> : <Copy size={14} />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="mt-3 text-[13px] text-mist">
              {o.needs}{' '}
              <a href={o.script} className="text-bone-dim underline decoration-line-strong underline-offset-4 hover:text-bone" target="_blank" rel="noreferrer">
                Read the script first
              </a>
              .
            </p>

            <div className="mt-8 grid gap-8 lg:grid-cols-12">
              <ol className="flex flex-col lg:col-span-7">
                {o.steps.map((s, i) => (
                  <li key={s} className="grid grid-cols-[28px_1fr] gap-3 border-b border-line py-3 last:border-0">
                    <span className="font-mono text-[11px] text-mem">{String(i + 1).padStart(2, '0')}</span>
                    <span className="text-[14px] text-bone-dim">{s}</span>
                  </li>
                ))}
              </ol>
              <div className="flex flex-col gap-4 lg:col-span-4 lg:col-start-9">
                <div className="rounded-md border border-line p-4">
                  <div className="label mb-2">Left to you</div>
                  <p className="text-[13px] text-mist">Browsers don’t let installers add extensions: to connect Chrome, Edge or Brave, open the extensions page, turn on Developer mode, click Load unpacked and pick the folder the installer shows you. On a Mac, also approve the permission prompts, and run gh auth login if you want GitHub activity. Terminal capture needs zsh or PowerShell.</p>
                </div>
                <div className="rounded-md border border-line p-4">
                  <div className="label mb-2">Good to know</div>
                  <p className="text-[13px] text-mist">{o.note}</p>
                </div>
                <div className="rounded-md border border-line p-4">
                  <div className="label mb-2">Source</div>
                  <a href="https://github.com/DanKan0517-then/GraphMemOS" target="_blank" rel="noreferrer" className="font-mono text-[12.5px] text-bone-dim hover:text-bone">
                    github.com/DanKan0517-then/GraphMemOS
                  </a>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
