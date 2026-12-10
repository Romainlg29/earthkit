'use client'

import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useEffect, useState } from 'react'

import { playgroundUrl } from '@/lib/shared'

// Browser only: three/webgpu has nothing to render on the server
const HeroGlobe = dynamic(() => import('./hero-globe'), { ssr: false })

/** True once the page has loaded and the main thread is idle, so the title and buttons paint and answer first. */
const useIdle = () => {
  const [idle, setIdle] = useState(false)

  useEffect(() => {
    let cancel = () => {}
    const start = () => {
      // Safari has no requestIdleCallback: a short timeout after load does the same job there
      if (typeof requestIdleCallback === 'function') {
        const handle = requestIdleCallback(() => setIdle(true), { timeout: 2000 })

        cancel = () => cancelIdleCallback(handle)
      } else {
        const handle = setTimeout(() => setIdle(true), 300)

        cancel = () => clearTimeout(handle)
      }
    }

    if (document.readyState === 'complete') start()
    else addEventListener('load', start, { once: true })

    return () => {
      removeEventListener('load', start)
      cancel()
    }
  }, [])

  return idle
}

/** The landing's first screen, and its only one: the title over the Earth's limb at dawn. */
export const Hero = () => {
  const idle = useIdle()
  const [ready, setReady] = useState(false)

  return (
    <section className="hero">
      {/* Hidden until its first stages are done, then faded in over the dawn gradient */}
      <div className="hero-globe" data-ready={ready}>
        {idle && <HeroGlobe onReady={() => setReady(true)} />}
      </div>
      <div className="hero-fade" aria-hidden />
      <div className="hero-content">
        <p className="hero-eyebrow">earthkit</p>
        <h1 className="hero-title">The whole Earth, in your three.js scene.</h1>
        <p className="hero-text">
          A WebGPU globe and map engine for three.js and React Three Fiber: terrain, imagery, map styles and a physically based sky, precise to the centimetre
          anywhere on the planet.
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
}
