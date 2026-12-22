import { useState, type FormEvent } from 'react'
import { AlertTriangle, CircleCheck, Loader2, Plus, X } from 'lucide-react'
import { PageHeader, Tag, cx } from '../../components/ui'
import { DEFAULT_BASE_URL } from '../../lib/api'
import { useStore } from '../../lib/store'
import { CaptureToggle } from '../Shell'

function Row({ title, hint, children }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid gap-4 border-b border-line py-6 last:border-0 md:grid-cols-[280px_1fr]">
      <div>
        <h3 className="text-[14px] text-bone">{title}</h3>
        {hint && <p className="mt-1 text-[12.5px] text-mist">{hint}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

function ListEditor({ id, items, onChange, placeholder, validate }: { id: string; items: string[]; onChange: (v: string[]) => void; placeholder: string; validate?: (v: string) => string | null }) {
  const [v, setV] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const add = (e: FormEvent) => {
    e.preventDefault()
    const x = v.trim()
    if (!x) return
    const problem = validate?.(x) ?? (items.includes(x) ? 'Already in the list.' : null)
    if (problem) return setErr(problem)
    onChange([...items, x])
    setV('')
    setErr(null)
  }
  return (
    <div>
      <div className="flex flex-wrap gap-1.5">
        {items.map((i) => (
          <span key={i} className="inline-flex items-center gap-1 rounded-sm border border-line-strong py-0.5 pl-2 pr-1 font-mono text-[11.5px] text-bone-dim">
            {i}
            <button onClick={() => onChange(items.filter((x) => x !== i))} className="rounded-sm p-0.5 text-mist hover:text-bone" aria-label={`Remove ${i}`}>
              <X size={11} />
            </button>
          </span>
        ))}
        {!items.length && <span className="text-[12.5px] text-mist-dim">None</span>}
      </div>
      <form onSubmit={add} className="mt-2.5 flex max-w-[420px] gap-2" noValidate>
        <input id={id} value={v} onChange={(e) => { setV(e.target.value); setErr(null) }} placeholder={placeholder} className="field py-1.5 font-mono text-[12px]" aria-invalid={!!err} aria-describedby={`${id}-err`} />
        <button className="btn-ghost px-2.5 py-1.5" aria-label="Add" disabled={!v.trim()}>
          <Plus size={14} />
        </button>
      </form>
      {err && (
        <p id={`${id}-err`} className="mt-1 text-[12px] text-rust">
          {err}
        </p>
      )}
    </div>
  )
}

export function SettingsPage() {
  const { settings, update, backend, checkBackend, api, loadLive, isDemo } = useStore()
  const [url, setUrl] = useState(settings.baseUrl)
  const [urlErr, setUrlErr] = useState<string | null>(null)
  const [runState, setRunState] = useState<{ busy: boolean; msg: string | null; ok: boolean | null }>({ busy: false, msg: null, ok: null })

  const saveUrl = (e: FormEvent) => {
    e.preventDefault()
    try {
      const u = new URL(url.trim())
      if (!/^https?:$/.test(u.protocol)) throw new Error()
      setUrlErr(null)
      update({ baseUrl: u.origin + u.pathname.replace(/\/$/, '') })
    } catch {
      setUrlErr('Enter a full http:// or https:// address, for example http://127.0.0.1:8765')
    }
  }

  const runDemo = async () => {
    setRunState({ busy: true, msg: null, ok: null })
    try {
      await api.runDemoSession()
      await loadLive()
      setRunState({ busy: false, msg: 'The backend ran the demonstration session. Episodes were reloaded.', ok: true })
    } catch (e) {
      setRunState({ busy: false, msg: (e as Error).message, ok: false })
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <PageHeader eyebrow="Settings" title="Data, capture and privacy">
        Settings are kept in this browser. The report’s API has no settings endpoint, so capture filters set here document your intent but are not yet sent to the backend.
      </PageHeader>

      <div>
        <Row title="Data source" hint="Demo mode uses labelled sample data. Live mode only shows what your backend returns.">
          <div role="radiogroup" aria-label="Data source" className="flex flex-col gap-2 sm:flex-row">
            {(
              [
                ['demo', 'Demo data', 'Sample session from the report. No network calls.'],
                ['live', 'Live backend', 'Calls the FastAPI service at the address below.'],
              ] as const
            ).map(([m, label, desc]) => (
              <button key={m} role="radio" aria-checked={settings.mode === m} onClick={() => update({ mode: m })} className={cx('flex-1 rounded-md border px-4 py-3 text-left transition-colors', settings.mode === m ? 'border-mem/50 bg-mem-soft/50' : 'border-line-strong hover:border-mist-dim')}>
                <span className="flex items-center gap-2 text-[13.5px] text-bone">
                  <span className={cx('h-3 w-3 rounded-full border', settings.mode === m ? 'border-mem bg-mem' : 'border-mist-dim')} />
                  {label}
                </span>
                <span className="mt-1 block text-[12px] text-mist">{desc}</span>
              </button>
            ))}
          </div>
        </Row>

        <Row title="Backend address" hint={<>Default {DEFAULT_BASE_URL}. The backend must allow this page’s origin (CORS).</>}>
          <form onSubmit={saveUrl} className="flex max-w-[520px] flex-col gap-2 sm:flex-row" noValidate>
            <input id="backend-url" value={url} onChange={(e) => setUrl(e.target.value)} className="field font-mono" aria-invalid={!!urlErr} aria-describedby="backend-url-err" spellCheck={false} />
            <button className="btn-ghost shrink-0" disabled={url.trim() === settings.baseUrl}>
              Save
            </button>
          </form>
          {urlErr && (
            <p id="backend-url-err" className="mt-1.5 text-[12px] text-rust">
              {urlErr}
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button className="btn-ghost" onClick={checkBackend} disabled={backend.state === 'checking'}>
              {backend.state === 'checking' ? <Loader2 size={14} className="animate-spin" /> : null} Test connection
            </button>
            {backend.state === 'online' && (
              <span className="flex items-center gap-1.5 text-[12.5px] text-mem">
                <CircleCheck size={14} /> GET /episodes answered
              </span>
            )}
            {backend.state === 'offline' && (
              <span className="flex items-start gap-1.5 text-[12.5px] text-rust">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" /> {backend.error}
              </span>
            )}
            {backend.state === 'unknown' && <span className="text-[12.5px] text-mist">Not checked yet</span>}
          </div>
          {!isDemo && (
            <div className="mt-4 border-t border-line pt-4">
              <button className="btn-ghost" onClick={runDemo} disabled={runState.busy}>
                {runState.busy && <Loader2 size={14} className="animate-spin" />} Run demo session on backend
              </button>
              <p className="mt-1.5 text-[12px] text-mist">Calls POST /run-demo-session, which creates a real Git repository and files on the backend machine.</p>
              {runState.msg && <p className={cx('mt-1.5 text-[12.5px]', runState.ok ? 'text-mem' : 'text-rust')}>{runState.msg}</p>}
            </div>
          )}
        </Row>

        <Row title="Capture" hint="Pausing stops activity capture and voice_command events in the real system.">
          <div className="flex flex-wrap items-center gap-3">
            <CaptureToggle />
            <Tag>{isDemo ? 'page state only' : 'no capture endpoint yet'}</Tag>
          </div>
        </Row>

        <Row title="Watched folders" hint="The filesystem connector observes only these folders. Nothing else on the machine is scanned.">
          <ListEditor id="watched-folders" items={settings.watchedFolders} onChange={(v) => update({ watchedFolders: v })} placeholder="/home/you/project" validate={(x) => (x.startsWith('/') || /^[A-Za-z]:\\/.test(x) || x.startsWith('~') ? null : 'Use an absolute path.')} />
        </Row>

        <Row title="Excluded domains" hint="Chrome and Brave never record visits to these domains.">
          <ListEditor id="excluded-domains" items={settings.excludedDomains} onChange={(v) => update({ excludedDomains: v })} placeholder="example.com" validate={(x) => (/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(x) ? null : 'Enter a domain such as example.com or *.bank')} />
        </Row>

        <Row title="Window-title filters" hint="Active Window drops titles from these apps entirely.">
          <ListEditor id="title-filters" items={settings.titleFilters} onChange={(v) => update({ titleFilters: v })} placeholder="App name" />
        </Row>

        <Row title="Terminal output" hint="Command output is not stored by default; only the command, directory and exit code are.">
          <label className="inline-flex items-center gap-3 text-[13px] text-bone-dim">
            <input type="checkbox" checked={settings.commandOutput} onChange={(e) => update({ commandOutput: e.target.checked })} className="h-4 w-4 accent-[#63F5A6]" />
            Store the first 20 lines of failing command output
          </label>
        </Row>

        <Row title="Motion" hint="Reduce animation across the site and workspace.">
          <div role="radiogroup" aria-label="Motion" className="inline-flex rounded border border-line-strong p-0.5">
            {(
              [
                ['system', 'System'],
                ['reduce', 'Reduced'],
                ['full', 'Full'],
              ] as const
            ).map(([m, l]) => (
              <button key={m} role="radio" aria-checked={settings.motion === m} onClick={() => update({ motion: m })} className={cx('rounded-sm px-3 py-1.5 text-[12.5px]', settings.motion === m ? 'bg-white/[0.08] text-bone' : 'text-mist hover:text-bone')}>
                {l}
              </button>
            ))}
          </div>
        </Row>
      </div>
    </div>
  )
}
