import { useEffect, useState } from 'react'
import { ArrowUpRight, Menu, X } from 'lucide-react'
import { Wordmark, cx } from '../components/ui'
import { wsHref } from '../lib/router'

const LINKS = [
  ['Product', '#product'],
  ['How It Works', '#how'],
  ['Architecture', '#architecture'],
  ['Memory Explorer', '#explorer'],
  ['Documentation', '#docs'],
  ['Install', '#install'],
] as const

export function Nav() {
  const [open, setOpen] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const fn = () => setScrolled(window.scrollY > 12)
    fn()
    window.addEventListener('scroll', fn, { passive: true })
    return () => window.removeEventListener('scroll', fn)
  }, [])

  return (
    <header className={cx('sticky z-40 border-b transition-colors duration-200', scrolled || open ? 'border-line bg-ink-0/85 backdrop-blur-md' : 'border-transparent bg-transparent')} style={{ top: 'env(safe-area-inset-top, 0px)' }}>
      <nav className="gutter mx-auto flex h-14 max-w-[1360px] items-center justify-between gap-6" aria-label="Main">
        <a href="#top" className="shrink-0" aria-label="GraphMemOS home">
          <Wordmark />
        </a>
        <ul className="hidden items-center gap-1 lg:flex">
          {LINKS.map(([label, href]) => (
            <li key={href}>
              <a href={href} className="rounded px-3 py-1.5 text-[13px] text-mist transition-colors hover:text-bone">
                {label}
              </a>
            </li>
          ))}
        </ul>
        <div className="flex items-center gap-2">
          <a href={wsHref('overview')} className="btn-primary hidden py-1.5 sm:inline-flex">
            Launch Workspace <ArrowUpRight size={14} />
          </a>
          <button className="btn-quiet lg:hidden" aria-expanded={open} aria-controls="mobile-nav" aria-label={open ? 'Close menu' : 'Open menu'} onClick={() => setOpen((o) => !o)}>
            {open ? <X size={18} /> : <Menu size={18} />}
          </button>
        </div>
      </nav>
      {open && (
        <div id="mobile-nav" className="gutter border-t border-line pb-4 lg:hidden">
          <ul className="flex flex-col py-2">
            {LINKS.map(([label, href]) => (
              <li key={href}>
                <a href={href} onClick={() => setOpen(false)} className="block border-b border-line py-3 text-[15px] text-bone-dim">
                  {label}
                </a>
              </li>
            ))}
          </ul>
          <a href={wsHref('overview')} className="btn-primary w-full">
            Launch Workspace <ArrowUpRight size={14} />
          </a>
        </div>
      )}
    </header>
  )
}
