// Instance lifecycle test (`?test=lifecycle`, with `&strict` under StrictMode): a map with terrain, imagery and a plugin that
// the page mounts, unmounts and mounts again (`window.lifecycle`), counting how often each vanilla instance is disposed.
import { Canvas } from '@react-three/fiber'
import { Earth as EarthImpl, Imagery as ImageryImpl, Terrain as TerrainImpl } from '@earthkit/globe'
import { Earth, EarthProvider, Imagery, QuantizedMeshSource, RasterTileSource, Terrain, useEarth, RenderPipeline } from '@earthkit/globe/react'
import { Vignette } from '@earthkit/postprocessing/react'
import { useLayoutEffect, useState } from 'react'

declare global {
  interface Window {
    earth?: EarthImpl
    lifecycle?: {
      setMounted(mounted: boolean): void
      /** How many times each instance was disposed, in the order they were first disposed. */
      disposals(): Array<{ kind: string; calls: number }>
      imagery(): ImageryImpl | null
    }
  }
}

const disposeCalls = new Map<object, { kind: string; calls: number }>()
for (const [kind, prototype] of [['Earth', EarthImpl.prototype], ['Terrain', TerrainImpl.prototype], ['Imagery', ImageryImpl.prototype]] as const) {
  const dispose = prototype.dispose
  prototype.dispose = function (this: object) {
    const entry = disposeCalls.get(this) ?? { kind, calls: 0 }
    entry.calls++
    disposeCalls.set(this, entry)
    return dispose.call(this)
  }
}

let currentImagery: ImageryImpl | null = null
const base = import.meta.env.BASE_URL

const Expose = () => {
  const earth = useEarth()
  useLayoutEffect(() => {
    window.earth = earth
  }, [earth])
  return null
}

export const LifecycleTest = () => {
  const [mounted, setMounted] = useState(true)
  window.lifecycle = {
    setMounted,
    disposals: () => [...disposeCalls.values()],
    imagery: () => currentImagery,
  }
  // The provider owns the Earth, so unmounting it (not only <Earth>) is what disposes the instance.
  if (!mounted) return null
  return (
    <EarthProvider initialView={{ longitudeDegrees: -90, latitudeDegrees: 0, heightMeters: 3900, distanceMeters: 40_000, headingDegrees: -40, pitchDegrees: -30 }}>
      <Canvas renderer={{ forceWebGL: new URLSearchParams(location.search).has('webgl') }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={1}>
        <Earth>
          <Expose />
          <Terrain>
            <QuantizedMeshSource url={`${base}fixtures/terrain/`} />
          </Terrain>
          <Imagery ref={imagery => void (currentImagery = imagery)}>
            <RasterTileSource url={`${base}fixtures/imagery/{z}/{x}/{y}.png`} />
          </Imagery>
          <RenderPipeline>
            <Vignette strength={0.3} />
          </RenderPipeline>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
