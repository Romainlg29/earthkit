import { useThree } from '@react-three/fiber/extension'
import { createContext, use, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AgXToneMapping } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

import { AtmosphereParameters } from '../atmosphere/AtmosphereParameters.js'
import { Atmosphere as AtmosphereImpl, type AtmosphereOptions } from '../core/Atmosphere.js'
import { useEarth } from './context.js'
import { RenderPipelineHost, useClaimRenderPipeline } from './RenderPipeline.js'

/** What an unset `parameters` stands for. */
const DEFAULT_PARAMETERS = /*#__PURE__*/ new AtmosphereParameters()

/** AgX compresses highlights: imagery emitted at about 1.6 comes out close to its own colours. */
const FLAT_MAP_LUMINANCE_UNDER_AGX = 1.6

export interface AtmosphereProps extends AtmosphereOptions {
  /** Camera exposure applied before AgX tone mapping. Default: 10. */
  exposure?: number
  /**
   * How much of the sky clouds cover, 0 to 1 (see `Atmosphere.sunOcclusion`), for an app that draws no clouds or its own.
   * Leave it unset while `@earthkit/clouds` is installed: the clouds drive it. Unsetting it returns it to 0.
   */
  sunOcclusion?: number
  /**
   * Edge antialiasing after the atmosphere pass. The pass decides sky or ground per pixel from one depth
   * sample, which undoes the canvas's multisampling along silhouettes such as the planet's limb. `'fxaa'` is a
   * single cheap pass that smooths them again; it also softens fine text in imagery slightly. It runs last in
   * the pipeline's `display` stage, after plugins' display passes. Ignored when `renderPipeline` is false.
   * Default: `'fxaa'`.
   */
  antialiasing?: 'fxaa' | 'none'
  /**
   * Half a step of noise on the 8-bit output, so that smooth sky gradients (dusk, deep blue) do not band. Runs
   * after tone mapping, before the `display` passes. Ignored when `renderPipeline` is false. Default: true.
   */
  dithering?: boolean
  /**
   * Whether the atmosphere sets the canvas's render pipeline output: an `EarthRenderPipeline` with the scene,
   * aerial perspective and the sky, and the render passes plugins register (`earth.renderPasses`). False
   * leaves the pipeline to the children, which build it from `useAtmosphere()`: for example with
   * `createBackdropNode` as the `backdropNode` of @aeronautic/core's `volume_pass`, or with their own
   * `EarthRenderPipeline` for the plugins' passes. Default: true.
   */
  renderPipeline?: boolean
  /** Rendered inside the atmosphere: `useAtmosphere()` returns it there. */
  children?: ReactNode
}

const AtmosphereContext = createContext<AtmosphereImpl | null>(null)

/**
 * The vanilla `Atmosphere` of the nearest `<Atmosphere>`, for children that build their own render pipeline
 * or light effects with it. Reading it never causes a React render.
 */
export function useAtmosphere(): AtmosphereImpl {
  const atmosphere = use(AtmosphereContext)
  if (atmosphere === null) throw new Error('useAtmosphere: call it inside <Atmosphere>.')
  return atmosphere
}

/**
 * Sky, sunlight and aerial perspective. Takes over the canvas's render pipeline (unless `renderPipeline` is
 * false) and sets AgX tone mapping (restored on unmount). New `parameters` that change only the haze (`fromVisibility`,
 * `fromAerosol`) apply live (`Atmosphere.setParameters`: the textures load again, no shader compiles); others warn and
 * need a remount with a `key`. The first `parameters`, `cache`, `precomputedTextures`,
 * `generationBudgetMillisecondsPerFrame`, `aerialPerspectiveVolume`, `lightShafts` and `stars.starMap` are read once, at mount: the lookup textures are generated from the
 * parameters (or loaded from the cache). To load them again with another `cache` or `precomputedTextures` without remounting (which
 * rebuilds every shader), call `useAtmosphere().reload({ cache, precomputedTextures })`. `heightFog`, `moonlightIntensity`,
 * `stars.starIntensity`, `stars.airglowIntensity` and `standInSky` follow their props (a `standInSky` false at mount builds
 * none, so it cannot turn on later). Create the canvas renderer with `reversedDepthBuffer: true` for clean
 * haze at long range.
 */
export function Atmosphere({
  exposure = 10,
  parameters,
  cache,
  precomputedTextures,
  generationBudgetMillisecondsPerFrame,
  stars,
  moonlightIntensity = 1,
  aerialPerspectiveVolume,
  heightFog,
  lightShafts,
  standInSky,
  sunOcclusion,
  antialiasing = 'fxaa',
  dithering = true,
  renderPipeline = true,
  children,
}: AtmosphereProps) {
  const earth = useEarth()
  const renderer = useThree(state => state.renderer) as unknown as WebGPURenderer
  const [atmosphere] = useState(() => new AtmosphereImpl({ parameters, cache, precomputedTextures, generationBudgetMillisecondsPerFrame, stars, aerialPerspectiveVolume, lightShafts, standInSky }))

  const starIntensity = stars?.starIntensity ?? 1
  useLayoutEffect(() => {
    atmosphere.starIntensity = starIntensity
  }, [atmosphere, starIntensity])
  const airglowIntensity = stars?.airglowIntensity ?? 1
  useLayoutEffect(() => {
    atmosphere.airglowIntensity = airglowIntensity
  }, [atmosphere, airglowIntensity])
  useLayoutEffect(() => {
    atmosphere.moonlightIntensity = moonlightIntensity
  }, [atmosphere, moonlightIntensity])
  useLayoutEffect(() => {
    // Compared by value (the atmosphere keeps its own copy): the first parameters change nothing. Unset, the default's.
    const next = parameters ?? DEFAULT_PARAMETERS
    if (atmosphere.canSetParameters(next)) atmosphere.setParameters(next)
    else console.warn('<Atmosphere>: new parameters change more than the haze, which are compiled into the shaders: remount <Atmosphere> with a key that changes with them.')
  }, [atmosphere, parameters])

  const invalidate = useThree(state => state.invalidate)
  useLayoutEffect(() => {
    // Built at mount when true (the default); a uniform afterwards, so toggling it compiles nothing.
    if (standInSky === undefined) return
    atmosphere.standInSky = standInSky
    invalidate()
  }, [atmosphere, standInSky, invalidate])
  useLayoutEffect(() => {
    if (sunOcclusion === undefined) return
    atmosphere.sunOcclusion = sunOcclusion
    invalidate()
    return () => {
      atmosphere.sunOcclusion = 0
      invalidate()
    }
  }, [atmosphere, sunOcclusion, invalidate])
  const { visibilityMeters: fogVisibilityMeters, altitudeMeters: fogAltitudeMeters, scaleHeightMeters: fogScaleHeightMeters } = heightFog ?? {}
  useLayoutEffect(() => {
    atmosphere.heightFog.set({ visibilityMeters: fogVisibilityMeters, altitudeMeters: fogAltitudeMeters, scaleHeightMeters: fogScaleHeightMeters })
    invalidate()
  }, [atmosphere, fogVisibilityMeters, fogAltitudeMeters, fogScaleHeightMeters, invalidate])
  // Read through a ref, so a new invalidate function never reinstalls the atmosphere
  const invalidateRef = useRef(invalidate)
  useLayoutEffect(() => {
    invalidateRef.current = invalidate
  }, [invalidate])

  useLayoutEffect(() => {
    // With frameloop="demand", nothing else would redraw once the lookup textures are ready (after a reload too).
    atmosphere.onLoad = ready => {
      if (ready) invalidateRef.current()
    }
    const uninstall = atmosphere.install(renderer)
    earth.setAtmosphere(atmosphere)
    return () => {
      earth.setAtmosphere(null)
      atmosphere.onLoad = null
      uninstall()
    }
  }, [atmosphere, earth, renderer])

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

  useLayoutEffect(() => () => atmosphere.dispose(), [atmosphere])

  // The atmosphere decides the render pipeline (its own, or the app's): <Earth> does not host one meanwhile.
  useClaimRenderPipeline()

  return (
    <AtmosphereContext value={atmosphere}>
      {renderPipeline ? <RenderPipelineHost atmosphere={atmosphere} antialiasing={antialiasing} dithering={dithering} /> : null}
      {children}
    </AtmosphereContext>
  )
}
