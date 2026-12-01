import { Hero } from '@/components/landing/hero'
import { PlaygroundRedirect } from '@/components/playground-redirect'

/** The landing page: one screen, the hero. */
const HomePage = () => (
  <main className="flex flex-1 flex-col">
    <PlaygroundRedirect />
    <Hero />
  </main>
)

export default HomePage
