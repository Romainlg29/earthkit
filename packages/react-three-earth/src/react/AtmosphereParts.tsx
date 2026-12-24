import { useThree } from '@react-three/fiber/extension'
import { useLayoutEffect } from 'react'

import type { HeightFogOptions } from '../atmosphere/HeightFog.js'
import type { ObjectShadowOptions } from '../atmosphere/ObjectShadowMap.js'
import { useAtmospherePart } from './atmosphereContext.js'

/** What `<AtmosphereHeightFog>` uses for a visibility it is not given: a dense fog. */
const DEFAULT_FOG_VISIBILITY_METERS = 1000

/**
 * How bright `<AtmosphereStars>` draws the stars and the night airglow.
 */
export interface AtmosphereStarsProps {
  /** Brightness of the stars: 1 as a dark-adapted eye sees them, 0 hides them. Default: 1. */
  starIntensity?: number
  /** Brightness of the airglow, the upper air's faint light at night: 1 as a dark-adapted eye sees it, 0 turns it off. Default: 1. */
  airglowIntensity?: number
}

/**
 * Shows the stars and the airglow at night while mounted; without it the sky is black above the haze. A uniform: mounting
 * it compiles nothing. Read its state with `useAtmosphere(state => state.stars)`.
 * @example
 * ```tsx
 * import { Atmosphere, AtmosphereStars } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <Atmosphere>
 *     <AtmosphereStars starIntensity={1.5} />
 *   </Atmosphere>
 * )
 * ```
 */
export const AtmosphereStars = ({ starIntensity = 1, airglowIntensity = 1 }: AtmosphereStarsProps) => {
  const atmosphere = useAtmospherePart('AtmosphereStars')
  const invalidate = useThree(state => state.invalidate)

  useLayoutEffect(() => {
    atmosphere.starIntensity = starIntensity
    atmosphere.airglowIntensity = airglowIntensity
    invalidate()

    return () => {
      atmosphere.starIntensity = 0
      atmosphere.airglowIntensity = 0
      invalidate()
    }
  }, [atmosphere, starIntensity, airglowIntensity, invalidate])

  return null
}

/**
 * Fog that pools at low altitude, lit by the sky, while mounted: `visibilityMeters` at `altitudeMeters`, thinning over
 * `scaleHeightMeters` (see `HeightFog`; the visibility is 1000 m when not given). A uniform, so changing the props or mounting it compiles nothing. An infinite
 * visibility is no fog. Read its state with `useAtmosphere(state => state.heightFog)`.
 * @example
 * ```tsx
 * import { Atmosphere, AtmosphereHeightFog } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <Atmosphere>
 *     <AtmosphereHeightFog visibilityMeters={300} altitudeMeters={400} scaleHeightMeters={80} />
 *   </Atmosphere>
 * )
 * ```
 */
export const AtmosphereHeightFog = ({ visibilityMeters = DEFAULT_FOG_VISIBILITY_METERS, altitudeMeters, scaleHeightMeters }: HeightFogOptions) => {
  const atmosphere = useAtmospherePart('AtmosphereHeightFog')
  const invalidate = useThree(state => state.invalidate)

  useLayoutEffect(() => {
    atmosphere.heightFog.set({ visibilityMeters, altitudeMeters, scaleHeightMeters })
    invalidate()
  }, [atmosphere, visibilityMeters, altitudeMeters, scaleHeightMeters, invalidate])
  useLayoutEffect(() => {
    return () => {
      atmosphere.heightFog.set({})
      invalidate()
    }
  }, [atmosphere, invalidate])

  return null
}

/** The settings of `<AtmosphereObjectShadows>`: how far the shadows reach, and how fine they are. */
export type AtmosphereObjectShadowsProps = Omit<ObjectShadowOptions, 'enabled'>

/**
 * Makes models and buildings cast shadows from the sun while mounted: every mesh with `castShadow` and the map style's 3D
 * buildings, onto the terrain, the sea and each other. Mounting it or changing its props recompiles nothing. Read its state
 * with `useAtmosphere(state => state.objectShadows)`.
 * @example
 * ```tsx
 * import { Atmosphere, AtmosphereObjectShadows } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <Atmosphere>
 *     <AtmosphereObjectShadows distanceMeters={1000} mapSize={2048} />
 *   </Atmosphere>
 * )
 * ```
 */
export const AtmosphereObjectShadows = ({ distanceMeters, mapSize, cascades }: AtmosphereObjectShadowsProps) => {
  const atmosphere = useAtmospherePart('AtmosphereObjectShadows')
  const invalidate = useThree(state => state.invalidate)

  useLayoutEffect(() => {
    atmosphere.objectShadows.set({ distanceMeters, mapSize, cascades })
    invalidate()
  }, [atmosphere, distanceMeters, mapSize, cascades, invalidate])
  useLayoutEffect(() => {
    return () => {
      atmosphere.objectShadows.enabled = false
      invalidate()
    }
  }, [atmosphere, invalidate])

  return null
}

/**
 * Lets the sun shadows (the clouds of `@earthkit/clouds`) shade the haze while mounted: shafts of light converging on the sun
 * under broken clouds, darker haze under an overcast. Twelve shadow reads per pixel, for desktop GPUs. Mounting or unmounting
 * it recompiles the render pipeline's shader in the background: the screen keeps the old one until the new one is ready, which
 * `useAtmosphere(state => state.lightShaftsReady)` reports.
 * @example
 * ```tsx
 * import { Atmosphere, AtmosphereLightShafts, RenderPipeline } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <RenderPipeline>
 *     <Atmosphere>
 *       <AtmosphereLightShafts />
 *     </Atmosphere>
 *   </RenderPipeline>
 * )
 * ```
 */
export const AtmosphereLightShafts = () => {
  const atmosphere = useAtmospherePart('AtmosphereLightShafts')

  useLayoutEffect(() => {
    atmosphere.lightShafts = true

    return () => {
      atmosphere.lightShafts = false
    }
  }, [atmosphere])

  return null
}

/**
 * Reads the haze within 256 km from a small precomputed volume instead of evaluating the atmosphere per pixel while mounted:
 * the same result within a few 1/255, for a fraction of the cost. Mounting or unmounting it recompiles the render pipeline's
 * shader in the background: the screen keeps the old one until the new one is ready, which
 * `useAtmosphere(state => state.aerialPerspectiveVolumeReady)` reports.
 * @example
 * ```tsx
 * import { Atmosphere, AtmosphereAerialPerspectiveVolume } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <Atmosphere>
 *     <AtmosphereAerialPerspectiveVolume />
 *   </Atmosphere>
 * )
 * ```
 */
export const AtmosphereAerialPerspectiveVolume = () => {
  const atmosphere = useAtmospherePart('AtmosphereAerialPerspectiveVolume')

  useLayoutEffect(() => {
    atmosphere.aerialPerspectiveVolume = true

    return () => {
      atmosphere.aerialPerspectiveVolume = false
    }
  }, [atmosphere])

  return null
}

/**
 * Draws an approximate sky from the first frame while the lookup textures load, then fades it into the real one, while mounted:
 * single scattering, computed on the CPU in a few milliseconds, with the terrain's lighting. Without it the scene shows unhazed
 * over the canvas's clear colour until the textures are ready. The shaders contain its branch either way, so mounting it
 * compiles nothing; mount it with the atmosphere to have it on the first frame.
 * @example
 * ```tsx
 * import { Atmosphere, AtmosphereStandInSky } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <Atmosphere>
 *     <AtmosphereStandInSky />
 *   </Atmosphere>
 * )
 * ```
 */
export const AtmosphereStandInSky = () => {
  const atmosphere = useAtmospherePart('AtmosphereStandInSky')
  const invalidate = useThree(state => state.invalidate)

  useLayoutEffect(() => {
    atmosphere.standInSky = true
    invalidate()

    return () => {
      atmosphere.standInSky = false
      invalidate()
    }
  }, [atmosphere, invalidate])

  return null
}
