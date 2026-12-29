import type { Node } from 'three/webgpu'

import type { AerialPerspectiveNodes } from '../../atmosphere/AtmosphereContext.js'
import type { AtmosphereParameters } from '../../atmosphere/AtmosphereParameters.js'
import type { AtmosphereTextureCache } from '../../atmosphere/AtmosphereTextureCache.js'
import type { HeightFogOptions } from '../../atmosphere/HeightFog.js'
import type { NightSkyOptions } from '../../atmosphere/NightSky.js'
import type { ObjectShadowOptions } from '../../atmosphere/ObjectShadowMap.js'

/**
 * What an `Atmosphere` is built from: its physical parameters, the texture caches and the optional parts.
 */
export interface AtmosphereOptions {
  /**
   * The physical atmosphere and lookup texture sizes, copied: a new haze applies later with `setParameters`. Default:
   * Earth's (`new AtmosphereParameters()`).
   */
  parameters?: AtmosphereParameters
  /**
   * Keeps the generated lookup textures in IndexedDB, keyed by the parameters, so that later page loads
   * with the same parameters skip generation. True (the default) uses a shared cache holding the two most
   * recent sets (8 MB each); false always generates; or pass
   * your own `AtmosphereTextureCache`.
   */
  cache?: boolean | AtmosphereTextureCache
  /**
   * Opt-in: lookup textures generated earlier, so that even a first visit skips generation (2 to 3 s on a desktop GPU,
   * more on a phone) and only downloads and uploads them. The URL of a file `atmosphere.exportTextures()` wrote (fetched
   * when generation would start, unless the IndexedDB cache already holds the textures; host it with your app: about
   * 3 MB, gzipped already), or its bytes. The textures it gives are cached like generated ones, so later visits skip the download. It
   * serves only the parameters it was made with: for others, or when it fails to load, the textures are generated as
   * usual, with a warning. Default: none.
   */
  precomputedTextures?: string | URL | ArrayBuffer
  /**
   * GPU time spent generating the lookup textures per frame, in milliseconds (see
   * `AtmosphereTextures.budgetMillisecondsPerFrame`). Default: 4. Infinity generates them in one frame.
   */
  generationBudgetMillisecondsPerFrame?: number
  /** The stars: their brightness, or a star map instead of the procedural ones (see `NightSkyOptions`). */
  stars?: Omit<NightSkyOptions, 'moonlightIntensity'>
  /**
   * Brightness of the moonlight on the sky, the haze and the ground: 1 (the default) as a dark-adapted eye sees it, 0
   * turns it off. Changeable at run time (`moonlightIntensity`).
   */
  moonlightIntensity?: number
  /**
   * Whether the aerial perspective reads nearby haze from a small precomputed volume instead of evaluating the model
   * per pixel (see `AerialPerspectiveOptions.volume`), for every pass this atmosphere builds without saying otherwise
   * (`EarthRenderPipeline` and `<Atmosphere>` included). Read when the passes are built. Default: false.
   */
  aerialPerspectiveVolume?: boolean
  /**
   * Fog that pools at low altitude, lit by the sky (see `HeightFog`): `{ visibilityMeters: 300, altitudeMeters: 400,
   * scaleHeightMeters: 80 }` fills a valley whose floor is at 400 m. Changeable at run time (`heightFog.set(...)`).
   * Default: none.
   */
  heightFog?: HeightFogOptions
  /**
   * Shadows cast from the sun by meshes with `castShadow` and the map style's 3D buildings (see `ObjectShadowMap`): `{}` for
   * the defaults. Changeable at run time (`objectShadows.set(...)`). Default: none.
   */
  objectShadows?: ObjectShadowOptions
  /**
   * Light shafts: the sun shadows (clouds) shadow the haze, for every pass this atmosphere builds without saying
   * otherwise (see `AerialPerspectiveOptions.lightShafts`). Read when the passes are built. Default: false.
   */
  lightShafts?: boolean
  /**
   * An approximate sky, computed on the CPU in a few milliseconds, drawn from the first frame while the lookup textures
   * load, then faded into the real sky (`STAND_IN_SKY_FADE_MILLISECONDS`). Single scattering only: a little darker than the
   * real sky, much darker at twilight. Turned off, the scene shows unhazed over the clear colour until the textures are
   * ready. It adds a shader branch, so it is built at construction; built, it turns off and on at run time without a
   * compile (`Atmosphere.standInSky`). Default: true.
   */
  standInSky?: boolean
}

/**
 * What `useAtmosphere(selector)` reads, besides `instance` and `setHaze`: which features of the atmosphere are on, and
 * whether what is on screen draws them yet. The vanilla `Atmosphere` is the source of truth and mirrors its properties here;
 * change them by mounting the `Atmosphere*` parts (or, in vanilla, through the properties).
 * @example
 * ```ts
 * import type { Atmosphere } from '@earthkit/globe'
 *
 * declare const atmosphere: Atmosphere
 *
 * const { lightShafts, lightShaftsReady } = atmosphere.store.getState()
 * ```
 *
 * @internal
 */
export interface AtmosphereFeatures {
  /** True once the lookup textures are generated or loaded: the real sky shows. */
  ready: boolean
  /** The stars are drawn (`starIntensity` above 0). */
  stars: boolean
  /** Counts the changes of `context.nightSky`'s `starField` and `moonSurface` (plugins'): a render pipeline builds the sky's shader again when it changes. */
  nightSkyRevision: number
  /** The height fog is on (`heightFog.enabled`). */
  heightFog: boolean
  /** Models and buildings cast shadows (`objectShadows.enabled`). */
  objectShadows: boolean
  /** The sun shadows shade the haze (`lightShafts`). */
  lightShafts: boolean
  /**
   * What is on screen draws with the current `lightShafts`. False from changing it until the new shader has compiled in the
   * background and shows; true again after. Also true while no render pipeline reports (the app composes its own).
   */
  lightShaftsReady: boolean
  /** The aerial perspective reads its haze from the precomputed volume (`aerialPerspectiveVolume`). */
  aerialPerspectiveVolume: boolean
  /** What is on screen draws with the current `aerialPerspectiveVolume` (see `lightShaftsReady`). */
  aerialPerspectiveVolumeReady: boolean
  /** The stand-in sky shows while the lookup textures load (`standInSky`). */
  standInSky: boolean
}

/** Options of `Atmosphere.reload`: `cache` and `precomputedTextures` replace the atmosphere's own for this load and the later ones. */
export interface AtmosphereReloadOptions {
  /**
   * Whether the sky on screen stays until the new textures are ready: they load into a second set aside, then are copied
   * in within one frame (a few copy passes), so the change shows at once and nothing in between. Costs a second set of
   * textures (8 MB) while loading. False refills the textures on screen, showing the scene as on a first load
   * meanwhile (the stand-in sky, when on). Ignored while no sky shows yet (a first load). Default: true.
   */
  keepSky?: boolean
  /** As `AtmosphereOptions.cache`. Default: the atmosphere's current cache. */
  cache?: boolean | AtmosphereTextureCache
  /** As `AtmosphereOptions.precomputedTextures`; null for none. Default: the atmosphere's current ones. */
  precomputedTextures?: string | URL | ArrayBuffer | null
}

/** Options of `Atmosphere.createAerialPerspective`. */
export interface AerialPerspectiveOptions {
  /** Whether the sky shows the sun disk. Default: true. */
  showSun?: boolean
  /**
   * Whether geometry within 256 km reads the haze from a small precomputed volume (`AerialPerspectiveVolume`, refilled
   * once per frame) instead of evaluating the model per pixel: the same result within a few 1/255, for less GPU time
   * (0.5 ms of a 5 ms frame on an M4 at 2880×1800). False keeps the exact lookup everywhere. Default: the atmosphere's
   * `aerialPerspectiveVolume` (false unless set).
   */
  volume?: boolean
  /**
   * Whether the sun shadows (`earth.sunShadows`: the clouds of @earthkit/clouds) shadow the haze too: light shafts under
   * broken clouds, converging on the sun, and darker haze under an overcast. Twelve shadow reads per pixel, so off by
   * default. Default: the atmosphere's `lightShafts` (false unless set).
   */
  lightShafts?: boolean
}

/**
 * The opaque scene drawn in a pass of its own: its colour and depth textures. The shape of
 * @aeronautic/core's `SceneBackdrop`, which its `volume_pass` hands to a `backdropNode`.
 */
export interface SceneBackdrop {
  color: Node
  depth: Node
}

/**
 * The air between the camera and points along the rendered pixel's ray (see
 * `Atmosphere.createAerialPerspectiveAlongRay`). Call it inside a material's shader.
 */
export type AerialPerspectiveAlongRay = (distanceMeters: Node<'float'>, worldDirection?: Node<'vec3'>) => AerialPerspectiveNodes
