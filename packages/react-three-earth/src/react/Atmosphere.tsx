import { useThree } from '@react-three/fiber/extension'
import { use, useEffectEvent, useLayoutEffect, type ReactNode } from 'react'
import { AgXToneMapping, type Texture } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

import type { AtmosphereParameters } from '../atmosphere/AtmosphereParameters.js'
import type { AtmosphereTextureCache } from '../atmosphere/AtmosphereTextureCache.js'
import { HAZE_PARAMETERS } from '../atmosphere/AtmosphereModel.js'
import { Atmosphere as AtmosphereImpl } from '../core/Atmosphere.js'
import type { Earth } from '../core/Earth.js'
import { AtmosphereContext } from './atmosphereContext.js'
import { useEarth } from './context.js'
import { useWarnWhenInitialPropChanges } from './initialProps.js'
import { RenderPipelineContext } from './RenderPipeline.js'
import { useInstance } from './useInstance.js'

/** The parameters without the haze's fields, for comparing what is compiled in. */
const withoutHaze = (parameters: AtmosphereParameters): object => {
  const haze: readonly string[] = HAZE_PARAMETERS

  return Object.fromEntries(Object.entries(parameters).filter(([key]) => !haze.includes(key)))
}

/** AgX compresses highlights: imagery emitted at about 1.6 comes out close to its own colours. */
const FLAT_MAP_LUMINANCE_UNDER_AGX = 1.6

/**
 * The settings of `<Atmosphere>`; the `initial*` ones are read once, at mount.
 */
export interface AtmosphereProps {
  /** Camera exposure applied before AgX tone mapping. Default: 10. */
  exposure?: number
  /**
   * The physical atmosphere and lookup texture sizes the lookup textures are generated from (`AtmosphereParameters`). Read once, at mount (a
   * change warns in development: remount with a `key`). A new haze applies live without remounting:
   * `useAtmosphere(state => state.setHaze)` (`@earthkit/weather` calls it). Default: Earth's.
   * @example <Atmosphere initialParameters={AtmosphereParameters.fromVisibility(12_000)} />
   */
  initialParameters?: AtmosphereParameters
  /**
   * Keeps the generated lookup textures in IndexedDB so later page loads skip generation: true (the default) uses a shared
   * cache, false always generates, or pass your own `AtmosphereTextureCache`. Read once, at mount (a change warns in development);
   * `useAtmosphere(state => state.instance)?.reload({ cache })` loads them again with another.
   */
  initialCache?: boolean | AtmosphereTextureCache
  /**
   * Lookup textures generated earlier, so that even a first visit skips generation: the URL of a file
   * `atmosphere.exportTextures()` wrote (or `@earthkit/baked-atmosphere`'s), or its bytes. Read once, at mount (a change warns in
   * development); `instance.reload({ precomputedTextures })` loads others without a remount. Default: none.
   */
  initialPrecomputedTextures?: string | URL | ArrayBuffer
  /**
   * An equirectangular map of the stars instead of the procedural ones (see `NightSkyOptions.starMap`), for `<AtmosphereStars>`.
   * Pass it loaded; read once, at mount (a change warns in development). Default: procedural stars.
   */
  initialStarMap?: Texture
  /** GPU time spent generating the lookup textures per frame, in milliseconds. Read once, at mount. Default: 4. Infinity generates them in one frame. */
  generationBudgetMillisecondsPerFrame?: number
  /** Brightness of the moonlight on the sky, the haze and the ground: 1 (the default) as a dark-adapted eye sees it, 0 turns it off. A uniform. */
  moonlightIntensity?: number
  /**
   * How much of the sky clouds cover, 0 to 1 (see `Atmosphere.sunOcclusion`), for an app that draws no clouds or its own.
   * Leave it unset while `@earthkit/clouds` is installed: the clouds drive it. Unsetting it returns it to 0.
   */
  sunOcclusion?: number
  /** The features: `<AtmosphereStars>`, `<AtmosphereHeightFog>`, `<AtmosphereLightShafts>`, `<AtmosphereAerialPerspectiveVolume>` and `<AtmosphereStandInSky>`. */
  children?: ReactNode
}

/**
 * Sky, sunlight and aerial perspective, composited by the `<RenderPipeline>` it sits inside (outside one, compose
 * `useAtmosphere(state => state.instance)?.createBackdropNode` yourself). Sets AgX tone mapping while mounted. The
 * optional parts are children: `<AtmosphereStars>`, `<AtmosphereHeightFog>`, `<AtmosphereLightShafts>`,
 * `<AtmosphereAerialPerspectiveVolume>`, `<AtmosphereStandInSky>`; read state with `useAtmosphere(selector)`. The
 * `initial…` props are read at mount (the lookup textures come from them); haze changes live through
 * `useAtmosphere(state => state.setHaze)`. Create the renderer with `reversedDepthBuffer: true` for clean far haze.
 *
 * @example
 * ```tsx
 * import { Atmosphere, AtmosphereStandInSky, AtmosphereStars, RenderPipeline } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <RenderPipeline>
 *     <Atmosphere exposure={10}>
 *       <AtmosphereStandInSky />
 *       <AtmosphereStars />
 *     </Atmosphere>
 *   </RenderPipeline>
 * )
 * ```
 */
export const Atmosphere = ({
  exposure = 10,
  initialParameters,
  initialCache,
  initialPrecomputedTextures,
  initialStarMap,
  generationBudgetMillisecondsPerFrame,
  moonlightIntensity = 1,
  sunOcclusion,
  children,
}: AtmosphereProps) => {
  const earth = useEarth()
  const renderer = useThree(state => state.renderer) as unknown as WebGPURenderer

  // The haze applies live (`setHaze`), so only the fields compiled into the shaders count as a change.
  useWarnWhenInitialPropChanges('Atmosphere', 'initialParameters', initialParameters === undefined ? undefined : withoutHaze(initialParameters))
  useWarnWhenInitialPropChanges('Atmosphere', 'initialCache', initialCache)
  useWarnWhenInitialPropChanges('Atmosphere', 'initialPrecomputedTextures', initialPrecomputedTextures)
  useWarnWhenInitialPropChanges('Atmosphere', 'initialStarMap', initialStarMap?.uuid)
  const atmosphere = useInstance(() => {
    // The stand-in is built (its branch is in the shaders) and the stars are off, until their parts turn them on.
    const created = new AtmosphereImpl({
      parameters: initialParameters,
      cache: initialCache,
      precomputedTextures: initialPrecomputedTextures,
      generationBudgetMillisecondsPerFrame,
      stars: { starMap: initialStarMap, starIntensity: 0, airglowIntensity: 0 },
    })

    created.standInSky = false

    return created
  }, [])

  useLayoutEffect(() => {
    atmosphere.moonlightIntensity = moonlightIntensity
  }, [atmosphere, moonlightIntensity])

  const invalidate = useThree(state => state.invalidate)

  useSunOcclusion(atmosphere, sunOcclusion, invalidate)
  // An effect event, so a new invalidate function never reinstalls the atmosphere
  const invalidateLatest = useEffectEvent(() => invalidate())

  useLayoutEffect(() => {
    // With frameloop="demand", nothing else would redraw once the lookup textures are ready (after a reload too).
    atmosphere.onLoad = ready => {
      if (ready) invalidateLatest()
    }
    // Set first: a haze given to `setHaze` before this mounted applies before the textures start to generate.
    earth.setAtmosphere(atmosphere)
    const uninstall = atmosphere.install(renderer)

    return () => {
      earth.setAtmosphere(null)
      atmosphere.onLoad = null
      uninstall()
    }
  }, [atmosphere, earth, renderer])

  useToneMapping(renderer, earth, exposure)

  useJoinPipeline(atmosphere)

  return <AtmosphereContext value={atmosphere}>{children}</AtmosphereContext>
}

/** Dims the sun by the occlusion while given, back to none after. */
const useSunOcclusion = (atmosphere: AtmosphereImpl, sunOcclusion: number | undefined, invalidate: () => void): void => {
  useLayoutEffect(() => {
    if (sunOcclusion === undefined) return

    atmosphere.sunOcclusion = sunOcclusion
    invalidate()

    return () => {
      atmosphere.sunOcclusion = 0
      invalidate()
    }
  }, [atmosphere, sunOcclusion, invalidate])
}

/** AgX tone mapping at this exposure while mounted, with the flat map's luminance undoing it; the renderer's own after. */
const useToneMapping = (renderer: WebGPURenderer, earth: Earth, exposure: number): void => {
  useLayoutEffect(() => {
    const previousToneMapping = renderer.toneMapping
    const previousExposure = renderer.toneMappingExposure
    const previousFlatMapLuminance = earth.view.flatMapLuminance

    renderer.toneMapping = AgXToneMapping
    renderer.toneMappingExposure = exposure
    // The flat map shows imagery unlit: undo the exposure so it keeps its colours.
    earth.view.flatMapLuminance = FLAT_MAP_LUMINANCE_UNDER_AGX / exposure

    return () => {
      renderer.toneMapping = previousToneMapping
      renderer.toneMappingExposure = previousExposure
      earth.view.flatMapLuminance = previousFlatMapLuminance
    }
  }, [renderer, exposure, earth])
}

/** Joins the render pipeline it sits in; without one the app composes it. */
const useJoinPipeline = (atmosphere: AtmosphereImpl): void => {
  const pipeline = use(RenderPipelineContext)

  useLayoutEffect(() => {
    if (pipeline === null) return

    pipeline.atmosphere = atmosphere

    return () => {
      pipeline.atmosphere = null
    }
  }, [pipeline, atmosphere])
}
