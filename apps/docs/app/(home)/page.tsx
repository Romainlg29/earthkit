import { Hero } from '@/components/landing/hero'
import { PlaygroundRedirect } from '@/components/playground-redirect'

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
  <main className="flex flex-1 flex-col">
    <PlaygroundRedirect />
    <Hero />
    <div className="mx-auto w-full max-w-5xl px-4 pb-20">
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map(feature => (
          <div key={feature.title} className="rounded-xl border bg-fd-card p-4">
            <h2 className="mb-1 font-medium">{feature.title}</h2>
            <p className="text-sm text-fd-muted-foreground">{feature.text}</p>
          </div>
        ))}
      </section>
    </div>
  </main>
)

export default HomePage
