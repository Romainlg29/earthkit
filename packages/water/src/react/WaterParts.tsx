import { useLayoutEffect } from 'react'

import type { Water } from '../Water.js'
import type { WaterFeature } from '../waterSettings.js'
import { useWater } from './Water.js'

const claims = new WeakMap<Water, Map<WaterFeature, number>>()

/** Turns features on while at least one part claims them, so two parts for one feature never switch it off when one unmounts. */
const useWaterFeatures = (features: readonly WaterFeature[]): void => {
  const water = useWater()
  const key = features.join()

  useLayoutEffect(() => {
    const counts = claims.get(water) ?? new Map<WaterFeature, number>()

    claims.set(water, counts)
    const claimed = key.split(',') as WaterFeature[]

    for (const feature of claimed) {
      counts.set(feature, (counts.get(feature) ?? 0) + 1)
      water.setFeature(feature, true)
    }

    return () => {
      for (const feature of claimed) {
        const remaining = (counts.get(feature) ?? 1) - 1

        counts.set(feature, remaining)
        if (remaining === 0) water.setFeature(feature, null)
      }
    }
  }, [water, key])
}

/**
 * Draws waves near the camera: an FFT ocean shaped by the wind, the fetch and the water, tilting the terrain's normals,
 * with foam on the breaking crests. On while mounted; read it with `useWater(state => state.waves)`. Without it the sea
 * is the colour and gloss alone. `<WaterWaveMesh>` makes them geometry.
 *
 * @example
 * ```tsx
 * import { Water, WaterWaves } from '@earthkit/water/react'
 *
 * const Sea = () => (
 *   <Water preset="open-ocean"><WaterWaves /></Water>
 * )
 * ```
 */
export const WaterWaves = (): null => {
  useWaterFeatures(['waves'])

  return null
}

/**
 * Draws the sea near the camera as geometry moved by the waves (needs WebGPU and `<WaterWaves>`): crests rise, troughs
 * sink and the surface leans towards the crests; the surf, the caustics and boats' wakes show on it. On while mounted,
 * and mounting it compiles its shaders in the background instead of reloading anything; read it with
 * `useWater(state => state.waveMesh)`.
 *
 * @example
 * ```tsx
 * import { Water, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'
 *
 * const Sea = () => (
 *   <Water><WaterWaves /><WaterWaveMesh /></Water>
 * )
 * ```
 */
export const WaterWaveMesh = (): null => {
  useWaterFeatures(['waveMesh'])

  return null
}

/** Where `<WaterSeafloor>` takes the depth from. */
export type WaterSeafloorSource = 'shore' | 'elevation'

/** The props of `<WaterSeafloor>`. */
export interface WaterSeafloorProps {
  /**
   * `'shore'`: the seafloor slopes down from the nearest shore at `seafloorSlope`, so needs no data (on the wave mesh).
   * `'elevation'`: also the terrain's own elevation below `seaLevelMeters`, for a source that holds the seafloor (Terrarium
   * through `RasterDemSource` with `flattenBelowSeaLevel`), the shore's slope standing in where none is known.
   * Default: `'shore'`.
   */
  source?: WaterSeafloorSource
}

/**
 * Shows the seafloor through shallow water, tinted by `seafloorColor`. On while mounted; read it with
 * `useWater(state => state.seafloorFromShore)` and `state.depthFromElevation`.
 *
 * @example
 * ```tsx
 * import { Water, WaterSeafloor, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'
 *
 * const Sea = () => (
 *   <Water preset="calm"><WaterWaves /><WaterWaveMesh /><WaterSeafloor source="elevation" /></Water>
 * )
 * ```
 */
export const WaterSeafloor = ({ source = 'shore' }: WaterSeafloorProps): null => {
  useWaterFeatures(source === 'elevation' ? ['seafloorFromShore', 'depthFromElevation'] : ['seafloorFromShore'])

  return null
}
