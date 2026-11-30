'use client'

import dynamic from 'next/dynamic'
import Link from 'next/link'

import { playgroundUrl } from '@/lib/shared'

// Browser only: three/webgpu has nothing to render on the server
const HeroGlobe = dynamic(() => import('./hero-globe'), { ssr: false })

/** The landing's first screen: the title over the Earth's limb at dawn. */
export const Hero = () => (
  <section className="hero">
    <div className="hero-globe" aria-hidden>
      <HeroGlobe />
    </div>
    <div className="hero-fade" aria-hidden />
    <div className="hero-content">
      <p className="hero-eyebrow">earthkit</p>
      <h1 className="hero-title">The whole Earth, in your three.js scene.</h1>
      <p className="hero-text">
        A WebGPU globe and map engine for three.js and React Three Fiber: terrain, imagery, map styles and a physically based sky, precise to the
        centimetre anywhere on the planet.
      </p>
      <div className="hero-actions">
        <Link href="/docs/globe/start/quick-start/" className="hero-button hero-button-primary">
          Get started
        </Link>
        <Link href="/docs/globe/examples/first-globe/" className="hero-button">
          Examples
        </Link>
        {/* A plain <a>: the playground is its own app, not a Next route */}
        <a href={playgroundUrl} className="hero-button">
          Playground
        </a>
      </div>
    </div>
    <p className="hero-credits">Terrain: Re:Earth Terrain, Mapterhorn · Sentinel-2 cloudless by EOX IT Services GmbH</p>
  </section>
)
