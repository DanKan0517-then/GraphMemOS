import { useEffect } from 'react'
import { Features } from './Features'
import { Hero } from './Hero'
import { Install } from './Install'
import { HowItWorks } from './HowItWorks'
import { Nav } from './Nav'
import { Problem } from './Problem'
import { Architecture, ConnectorsSection, Docs, Explorer, Footer } from './Sections'

export function Landing({ section }: { section: string | null }) {
  useEffect(() => {
    if (!section || section === 'top') {
      window.scrollTo({ top: 0 })
      return
    }
    const el = document.getElementById(section)
    if (el) requestAnimationFrame(() => el.scrollIntoView({ block: 'start' }))
  }, [section])

  return (
    <div className="relative min-h-screen bg-ink-0">
      <a href="#product" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-50 focus:rounded focus:bg-bone focus:px-3 focus:py-2 focus:text-ink-0">
        Skip to content
      </a>
      <Nav />
      <main className="[&_section]:scroll-mt-14">
        <Hero />
        <Problem />
        <HowItWorks />
        <Features />
        <Install />
        <Explorer />
        <ConnectorsSection />
        <Architecture />
        <Docs />
      </main>
      <Footer />
    </div>
  )
}
