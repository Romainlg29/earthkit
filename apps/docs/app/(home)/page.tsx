import Link from 'next/link'

import { Example } from '@/components/example'
import { PlaygroundRedirect } from '@/components/playground-redirect'
import { playgroundUrl, tagline } from '@/lib/shared'

const FEATURES = [
  { title: 'Terrain and imagery', text: 'Quantized mesh or raster DEM terrain, any XYZ imagery composed on the GPU, streamed within a memory budget.' },
  { title: 'Map styles', text: 'MapLibre style documents draped on the terrain: vector tiles, labels, icons, 3D buildings and heatmaps.' },
  { title: 'Physically based sky', text: 'Bruneton precomputed scattering in TSL: sky, sunlight, aerial perspective and the sun for any date.' },
  { title: 'Centimetre precision', text: 'An Earth-fixed three.js scene with 64-bit model-view matrices: no jitter anywhere on the planet.' },
  { title: 'React and vanilla', text: 'Every component wraps a three.js class of the same name. Use either, or both.' },
  { title: 'Plugins', text: 'Drawing, measuring, geocoding, swipe comparison, stylised terrain, water, clouds, scattering and weather.' },
]

/** The landing page. */
const HomePage = () => (
  <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-10 px-4 py-12 md:py-16">
    <PlaygroundRedirect />
    <section className="flex flex-col items-start gap-5">
      <h1 className="text-4xl font-semibold tracking-tight md:text-5xl">{tagline}</h1>
      <p className="max-w-2xl text-lg text-fd-muted-foreground">
        A 3D globe and 2D map with streaming terrain, imagery, vector map styles and a physically based atmosphere, on WebGPU with a WebGL 2
        fallback. Built to be extended, and built for coding agents.
      </p>
      <div className="flex flex-wrap gap-3">
        <Link href="/docs/globe/start/quick-start/" className="rounded-lg bg-fd-primary px-4 py-2 text-sm font-medium text-fd-primary-foreground">
          Get started
        </Link>
        <Link href="/docs/globe/examples/first-globe/" className="rounded-lg border px-4 py-2 text-sm font-medium">
          Examples
        </Link>
        {/* A plain <a>: the playground is its own app, not a Next route */}
        <a href={playgroundUrl} className="rounded-lg border px-4 py-2 text-sm font-medium">
          Playground
        </a>
      </div>
    </section>
    <Example name="first-globe" />
    <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {FEATURES.map(feature => (
        <div key={feature.title} className="rounded-xl border bg-fd-card p-4">
          <h2 className="mb-1 font-medium">{feature.title}</h2>
          <p className="text-sm text-fd-muted-foreground">{feature.text}</p>
        </div>
      ))}
    </section>
  </main>
)

export default HomePage
