// `?test=provider`: <EarthProvider> sits outside <Canvas>, and R3F's context bridge carries it in. Two maps side by side
// each own their instance; a component outside a canvas and one inside it read the same one; <Earth> with no provider
// throws an error that names the fix.
import { Canvas } from '@react-three/fiber'
import { Component, useLayoutEffect, type ErrorInfo, type ReactNode } from 'react'
import type { Earth as EarthImpl } from '@earthkit/globe'
import { Earth, EarthProvider, QuantizedMeshSource, Terrain, useEarth } from '@earthkit/globe/react'

type Side = 'outside' | 'inside'

declare global {
  interface Window {
    providerTest: {
      /** Per map, the Earth the component outside the canvas and the one inside it read. */
      earths: Array<Partial<Record<Side, EarthImpl>>>
      missingProviderMessage: string | null
    }
  }
}

window.providerTest = { earths: [], missingProviderMessage: null }
const base = import.meta.env.BASE_URL

const Report = ({ map, side }: { map: number; side: Side }) => {
  const earth = useEarth()
  useLayoutEffect(() => {
    ;(window.providerTest.earths[map] ??= {})[side] = earth
  }, [earth, map, side])
  return null
}

const ProviderMap = ({ map, longitudeDegrees }: { map: number; longitudeDegrees: number }) => {
  return (
    <EarthProvider initialView={{ longitudeDegrees, latitudeDegrees: 0, heightMeters: 3900, distanceMeters: 40_000, headingDegrees: -40, pitchDegrees: -30 }}>
      <Report map={map} side="outside" />
      <div style={{ width: '50vw', height: '100vh', float: 'left' }}>
        <Canvas renderer={{ forceWebGL: new URLSearchParams(location.search).has('webgl') }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={1}>
          <Earth>
            <Report map={map} side="inside" />
            <Terrain>
              <QuantizedMeshSource url={`${base}fixtures/terrain/`} />
            </Terrain>
          </Earth>
        </Canvas>
      </div>
    </EarthProvider>
  )
}

/** Catches what `<Earth>` throws without a provider, so the page keeps running. */
class Catch extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override componentDidCatch(error: Error, _info: ErrorInfo) {
    window.providerTest.missingProviderMessage = error.message
  }
  override render() {
    return this.state.failed ? null : this.props.children
  }
}

export const ProviderTest = () => {
  return (
    <>
      <ProviderMap map={0} longitudeDegrees={-90} />
      <ProviderMap map={1} longitudeDegrees={-89.9} />
      <Catch>
        <Canvas style={{ position: 'fixed', width: 10, height: 10 }}>
          <Earth />
        </Canvas>
      </Catch>
    </>
  )
}
