import { Vector3, type Camera } from 'three'
import { cameraProjectionMatrixInverse, cameraWorldMatrix, screenUV } from 'three/tsl'
import type { Node, WebGPURenderer } from 'three/webgpu'

import { AerialPerspectiveNode } from '../atmosphere/AerialPerspectiveNode.js'
import {
  AtmosphereContext,
  correctPositionForEllipsoid,
  getOvercastSkyIlluminance,
  type AerialPerspectiveNodes,
  type AtmosphereCameraNodes,
  type SunAndSkyIlluminanceNodes,
  type SunAndSkyIlluminanceOptions,
} from '../atmosphere/AtmosphereContext.js'
import { AtmosphereIlluminance, type SunAndSkyIlluminance } from '../atmosphere/AtmosphereIlluminance.js'
import { AtmosphereModel, HAZE_PARAMETERS, LENGTH_UNIT_METERS } from '../atmosphere/AtmosphereModel.js'
import { AtmosphereLight } from '../atmosphere/AtmosphereLight.js'
import { AtmosphereParameters } from '../atmosphere/AtmosphereParameters.js'
import { AtmosphereTextureCache, createAtmosphereCacheKey, type AtmosphereTextureData } from '../atmosphere/AtmosphereTextureCache.js'
import { encodeAtmosphereTextures, gzipAtmosphereTextures, readAtmosphereTextureFile } from '../atmosphere/AtmosphereTextureFile.js'
import { AtmosphereTextures, isPlausible } from '../atmosphere/AtmosphereTextures.js'
import { getSunDirectionECEF } from '../atmosphere/ephemeris.js'
import { HeightFog, type HeightFogOptions } from '../atmosphere/HeightFog.js'
import { NightSky, type NightSkyOptions } from '../atmosphere/NightSky.js'
import { StandInSky } from '../atmosphere/StandInSky.js'
import { createScreenCameraNodes, screenViewDirection, viewToWorldDirection } from './screenNodes.js'
import { createStore, type Store } from './store.js'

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
   * recent sets (8 MB each with half-float scattering, 16 MB with 32-bit); false always generates; or pass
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
   * Light shafts: the sun shadows (clouds) shadow the haze, for every pass this atmosphere builds without saying
   * otherwise (see `AerialPerspectiveOptions.lightShafts`). Read when the passes are built. Default: false.
   */
  lightShafts?: boolean
  /**
   * An approximate sky, computed on the CPU in a few milliseconds, drawn from the first frame while the lookup
   * textures load, then faded into the real sky (`STAND_IN_SKY_FADE_MILLISECONDS`), with the terrain's lighting. Single
   * scattering only: a little darker than the real sky, and much darker at twilight. Turned off, the scene shows unhazed
   * over the canvas's clear colour until the textures are ready. It adds a branch to the aerial perspective's shader and
   * the lit materials', so it is built at construction; once the textures are ready that branch is skipped, at the
   * cost of a slightly larger shader. Built, it turns off and on again at run time without a shader compile
   * (`Atmosphere.standInSky`). Default: true.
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
  /** The height fog is on (`heightFog.enabled`). */
  heightFog: boolean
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
   * textures (8 to 16 MB) while loading. False refills the textures on screen, showing the scene as on a first load
   * meanwhile (the stand-in sky, when on). Ignored while no sky shows yet (a first load). Default: true.
   */
  keepSky?: boolean
  /** As `AtmosphereOptions.cache`. Default: the atmosphere's current cache. */
  cache?: boolean | AtmosphereTextureCache
  /** As `AtmosphereOptions.precomputedTextures`; null for none. Default: the atmosphere's current ones. */
  precomputedTextures?: string | URL | ArrayBuffer | null
}

let sharedCache: AtmosphereTextureCache | null = null

const resolveCache = (cache: boolean | AtmosphereTextureCache): AtmosphereTextureCache | null => {
  return cache === false ? null : cache === true ? (sharedCache ??= new AtmosphereTextureCache()) : cache
}

let warnedAboutStandInSky = false

/** A deep copy of a field of `AtmosphereParameters`: vectors cloned, plain objects (`textureSizesTexels`) copied. */
const copyField = (value: unknown): unknown => {
  if (value === null || typeof value !== 'object') return value

  if ('clone' in value && typeof value.clone === 'function') return (value.clone as () => unknown).call(value)

  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, copyField(field)]))
}

/** A copy of the parameters, of the same class, that the atmosphere owns: `setParameters` changes it, never the app's. */
const copyParameters = <Parameters extends AtmosphereParameters>(parameters: Parameters): Parameters => {
  const copy = Object.create(Object.getPrototypeOf(parameters) as object) as Record<string, unknown>

  for (const [key, value] of Object.entries(parameters)) copy[key] = copyField(value)

  return copy as unknown as Parameters
}

/** The fields of `parameters` that differ from `current` and the haze cannot carry (`HAZE_PARAMETERS`). */
/** The haze's fields of some parameters, copied. */
type Haze = Pick<AtmosphereParameters, (typeof HAZE_PARAMETERS)[number]>

const copyHaze = (from: Haze, to: Haze): void => {
  to.mieScatteringPerMeter = from.mieScatteringPerMeter.clone()
  to.mieExtinctionPerMeter = from.mieExtinctionPerMeter.clone()
  to.mieScaleHeightMeters = from.mieScaleHeightMeters
  to.miePhaseAsymmetry = from.miePhaseAsymmetry
}

const sameHaze = (a: Haze, b: Haze): boolean => {
  return HAZE_PARAMETERS.every(key => JSON.stringify(a[key]) === JSON.stringify(b[key]))
}

const fieldsBeyondHaze = (current: AtmosphereParameters, parameters: AtmosphereParameters): string[] => {
  const haze: readonly string[] = HAZE_PARAMETERS
  const keys = new Set([...Object.keys(current), ...Object.keys(parameters)])
  const fields: string[] = []

  for (const key of keys) {
    if (haze.includes(key)) continue

    const a: unknown = (current as unknown as Record<string, unknown>)[key]
    const b: unknown = (parameters as unknown as Record<string, unknown>)[key]

    if (a !== b && JSON.stringify(a) !== JSON.stringify(b)) fields.push(key)
  }

  return fields
}

const cameraPositionScratch = /*#__PURE__*/ new Vector3()
const upScratch = /*#__PURE__*/ new Vector3()
const modelPositionScratch = /*#__PURE__*/ new Vector3()

/** Options of `Atmosphere.createAerialPerspective`. */
export interface AerialPerspectiveOptions {
  /** Whether the sky shows the sun disk. Default: true. */
  showSun?: boolean
  /**
   * Whether geometry within 256 km reads the haze from a small precomputed volume (`AerialPerspectiveVolume`, refilled
   * once per frame) instead of evaluating the model per pixel: the same result within about 1/255, for a fraction of
   * the cost (to be confirmed on GPUs). False keeps the exact lookup everywhere. Default: the atmosphere's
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

let warnedAboutDepthBuffer = false

/**
 * Physically based sky, sun light and aerial perspective: Bruneton's precomputed atmospheric scattering
 * (2017), with lookup textures generated on the GPU at startup and no network fetches.
 *
 * - `light`: the sun, lighting node materials (terrain tiles) with attenuated sunlight and sky irradiance.
 *   `Earth.setAtmosphere` adds it to the scene.
 * - `createAerialPerspective`: the post-processing node that draws the sky and hazes distant geometry.
 * - `update`: points the sun for a date. Call it every frame.
 *
 * Luminances are scaled so that sunlight at the top of the atmosphere is about 1.5; an exposure of
 * about 10 suits daylight. Create the renderer with `reversedDepthBuffer: true`: with a standard depth
 * buffer, distances to far terrain (seen from orbit) are too coarse and the haze bands.
 *
 * @example
 * ```ts
 * import { Atmosphere, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * earth.setAtmosphere(new Atmosphere())
 * ```
 */
export class Atmosphere {
  readonly context: AtmosphereContext
  readonly light: AtmosphereLight
  /** Sunlight and skylight at any point, on the CPU (see `getSunAndSkyIlluminance`). */
  readonly illuminance: AtmosphereIlluminance

  /**
   * Settles once the lookup textures are generated (true), or when generation is cancelled by `dispose`
   * or fails (false; failures are logged). Null before `install`.
   */
  ready: Promise<boolean> | null = null

  /** Where the lookup textures are cached between page loads, or null when they are always generated. Set by `reload`. */
  get cache(): AtmosphereTextureCache | null {
    return this.textureCache
  }

  protected textureCache: AtmosphereTextureCache | null

  /**
   * The features that are on and whether the screen shows them yet, read in React with `useAtmosphere(selector)`. Written
   * by the setters below, so a render pipeline watching it rebuilds when `aerialPerspectiveVolume` or `lightShafts` change.
   */
  readonly store: Store<AtmosphereFeatures>

  protected _aerialPerspectiveVolume: boolean
  protected _lightShafts: boolean
  /** The variant the render pipeline shows (`reportDrawn`), or null while none has reported. */
  protected drawn: { aerialPerspectiveVolume: boolean; lightShafts: boolean } | null = null

  /**
   * The default of `AerialPerspectiveOptions.volume` (see `AtmosphereOptions.aerialPerspectiveVolume`). A render pipeline
   * rebuilds when it changes: the new shader compiles in the background and the screen keeps the old one meanwhile.
   */
  get aerialPerspectiveVolume(): boolean {
    return this._aerialPerspectiveVolume
  }

  set aerialPerspectiveVolume(value: boolean) {
    this._aerialPerspectiveVolume = value
    this.syncStore()
  }

  /**
   * The default of `AerialPerspectiveOptions.lightShafts` (see `AtmosphereOptions.lightShafts`). A render pipeline rebuilds
   * when it changes: the new shader compiles in the background and the screen keeps the old one meanwhile.
   */
  get lightShafts(): boolean {
    return this._lightShafts
  }

  set lightShafts(value: boolean) {
    this._lightShafts = value
    this.syncStore()
  }

  /**
   * Called by the render pipeline each time it shows an output, with the aerial perspective's options that output was built
   * with (null when it no longer draws this atmosphere), so `lightShaftsReady` and `aerialPerspectiveVolumeReady` tell
   * when a change has reached the screen.
   */
  reportDrawn(drawn: { aerialPerspectiveVolume: boolean; lightShafts: boolean } | null): void {
    this.drawn = drawn
    this.syncStore()
  }

  protected computeFeatures(): AtmosphereFeatures {
    const drawn = this.drawn

    return {
      ready: this.context.texturesReady.value === 1,
      stars: this.starIntensity > 0,
      heightFog: this.context.heightFog.enabled,
      lightShafts: this._lightShafts,
      lightShaftsReady: drawn === null || drawn.lightShafts === this._lightShafts,
      aerialPerspectiveVolume: this._aerialPerspectiveVolume,
      aerialPerspectiveVolumeReady: drawn === null || drawn.aerialPerspectiveVolume === this._aerialPerspectiveVolume,
      standInSky: this.standInSky,
    }
  }

  /** Mirrors the properties into `store`, which tells its listeners only when a field changed. */
  protected syncStore(): void {
    this.store.setState(this.computeFeatures())
  }

  protected generation: AbortController | null = null

  constructor({
    parameters = new AtmosphereParameters(),
    cache = true,
    precomputedTextures,
    generationBudgetMillisecondsPerFrame,
    stars,
    moonlightIntensity,
    aerialPerspectiveVolume = false,
    heightFog,
    lightShafts = false,
    standInSky = true,
  }: AtmosphereOptions = {}) {
    this._aerialPerspectiveVolume = aerialPerspectiveVolume
    this._lightShafts = lightShafts
    // Its own copy: `setParameters` changes the haze in it, never in the object the app gave.
    parameters = copyParameters(parameters)
    this.context = new AtmosphereContext(parameters, {
      nightSky: new NightSky({ ...stars, moonlightIntensity }),
      heightFog: new HeightFog(heightFog),
      standInSky: standInSky ? new StandInSky(parameters) : null,
    })
    if (generationBudgetMillisecondsPerFrame !== undefined && generationBudgetMillisecondsPerFrame > 0) {
      this.context.textures.budgetMillisecondsPerFrame = generationBudgetMillisecondsPerFrame
    }

    this.light = new AtmosphereLight(this.context)
    this.illuminance = new AtmosphereIlluminance(parameters)
    this.textureCache = resolveCache(cache)
    this.precomputedTextures = precomputedTextures ?? null
    this.precomputedTexturesKey = createAtmosphereCacheKey(parameters, true)
    this.context.heightFog.onChange = () => this.syncStore()
    this.store = createStore(this.computeFeatures())
  }

  /**
   * The parameters (as a cache key) `precomputedTextures` were given for: a file serves only them, so after
   * `setParameters` gives another haze it is skipped without a download (and without a warning), until the haze returns.
   */
  protected precomputedTexturesKey: string

  /** The bytes of a `precomputedTextures` URL once downloaded, so that returning to its haze downloads nothing. */
  protected precomputedTexturesDownload: { source: string | URL; buffer: ArrayBuffer } | null = null

  /** `AtmosphereOptions.precomputedTextures`: loaded when generation starts and the cache does not hold the textures. */
  protected precomputedTextures: string | URL | ArrayBuffer | null

  /** The textures of `source` for these parameters, or null (with a warning saying why) when they cannot serve. */
  protected async loadPrecomputedTextures(
    source: string | URL | ArrayBuffer,
    signal: AbortSignal,
    parameters = this.parameters,
  ): Promise<AtmosphereTextureData | null> {
    try {
      let buffer: ArrayBuffer

      if (typeof source === 'string' || source instanceof URL) {
        const download = this.precomputedTexturesDownload

        if (download?.source === source) buffer = download.buffer
        else {
          const response = await fetch(source, { signal })

          if (!response.ok) throw new Error(`${response.status} ${response.statusText} for ${String(source)}`)

          buffer = await response.arrayBuffer()
          this.precomputedTexturesDownload = { source, buffer }
        }
      } else buffer = source

      const data = await readAtmosphereTextureFile(buffer, parameters)

      if (data === 'format') console.warn('Atmosphere: precomputedTextures is not a file from atmosphere.exportTextures(); generating the textures instead.')
      else if (data === 'decompression') {
        console.warn(
          'Atmosphere: this browser cannot decompress precomputedTextures (no DecompressionStream); generating the textures instead. Serve the file with Content-Encoding: gzip so the browser decompresses it.',
        )
      } else if (data === 'parameters') {
        console.warn(
          'Atmosphere: precomputedTextures were made for other parameters or another version of the library; generating the textures instead. Export them again with atmosphere.exportTextures().',
        )
      } else if (!isPlausible(data)) {
        console.warn(
          'Atmosphere: precomputedTextures hold values no sky can have (a failed export); generating the textures instead. Export them again on another device.',
        )
      } else return data
    } catch (error) {
      if (!signal.aborted) console.warn('Atmosphere: precomputedTextures did not load; generating the textures instead.', error)
    }

    return null
  }

  /**
   * The lookup textures as one gzipped file for `AtmosphereOptions.precomputedTextures` (`encodeAtmosphereTextures`,
   * then gzip: about 3 MB with the default sizes), read back from the GPU once they are ready. Run it once with your
   * app's parameters and serve the file with the app as it is (`atmosphere.bin.gz`; a server that adds
   * `Content-Encoding: gzip` to it works too).
   * @example
   * const file = await atmosphere.exportTextures()
   * const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([file])), download: 'atmosphere.bin.gz' })
   * link.click()
   */
  async exportTextures(): Promise<ArrayBuffer> {
    const renderer = this.renderer
    const ready = this.ready

    if (ready === null || renderer === null) {
      throw new Error('Atmosphere: exportTextures needs the atmosphere installed on a renderer (inside <Atmosphere>, or after install).')
    }

    if (!(await ready)) {
      throw new Error('Atmosphere: exportTextures needs the lookup textures, which failed to generate or were cancelled (a reload or dispose meanwhile).')
    }

    const data = await this.context.textures.readBack(renderer)

    // A reload during the read-back refills the textures: what was read may be half of each.
    if (this.ready !== ready) throw new Error('Atmosphere: the textures loaded again (reload) while exportTextures read them back; export again once ready.')

    // WebGL 2 does not guarantee half-float reads: a failed one leaves zeros, which must never ship to every visitor.
    if (!isPlausible(data)) {
      throw new Error('Atmosphere: exportTextures read the textures back wrong on this device (WebGL 2 half floats); export them on a WebGPU browser.')
    }

    return gzipAtmosphereTextures(encodeAtmosphereTextures(data, this.parameters))
  }

  /** The renderer of `install`, or null before. */
  protected renderer: WebGPURenderer | null = null

  /** The atmosphere's own copy of the parameters it was given: change the haze with `setParameters`, not here. */
  get parameters(): AtmosphereParameters {
    return this.context.parameters
  }

  /**
   * 0 to 1: how much sky, haze and sunlight there is. `Earth` fades it out on the flat map. At 0 the scene
   * shows unlit and unhazed, over the canvas's clear colour. Also sets the sun light's intensity (`Earth`
   * then keeps the light on until the flat map has fully unrolled). Costs nothing to change.
   */
  get opacity(): number {
    return this.context.opacity.value
  }

  set opacity(value: number) {
    this.context.opacity.value = value
    this.light.intensity = value
  }

  /**
   * Whether the stand-in sky shows while the lookup textures load (`AtmosphereOptions.standInSky`). Costs nothing to
   * change, no shader compiles: turned on while they load, it shows from the next frame. Only an atmosphere built with
   * one (the default) has a stand-in to show; turning it on in one built with `standInSky: false` warns and does nothing.
   */
  get standInSky(): boolean {
    return this.context.standInSky?.enabled ?? false
  }

  set standInSky(value: boolean) {
    const standInSky = this.context.standInSky

    if (standInSky !== null) {
      standInSky.enabled = value
      this.syncStore()
    } else if (value && !warnedAboutStandInSky) {
      warnedAboutStandInSky = true
      console.warn(
        'Atmosphere: this atmosphere was built with standInSky: false, so it has no stand-in sky to turn on. Build it with standInSky: true (the default) and turn it off with atmosphere.standInSky = false instead.',
      )
    }
  }

  /** Brightness of the stars: 1 as a dark-adapted eye sees them, 0 hides them. Costs nothing to change. */
  get starIntensity(): number {
    return this.context.nightSky.starIntensity.value
  }

  set starIntensity(value: number) {
    const wasOn = this.starIntensity > 0

    this.context.nightSky.starIntensity.value = value
    // A fade calls this every frame: only the flag's change is news.
    if (wasOn !== value > 0) this.syncStore()
  }

  /** Brightness of the airglow, the upper air's faint light at night: 1 as a dark-adapted eye sees it, 0 turns it off. */
  get airglowIntensity(): number {
    return this.context.nightSky.airglowIntensity.value
  }

  set airglowIntensity(value: number) {
    this.context.nightSky.airglowIntensity.value = value
  }

  /** Brightness of the moonlight on the sky, the haze and the ground: 1 as a dark-adapted eye sees it, 0 turns it off. */
  get moonlightIntensity(): number {
    return this.context.nightSky.moonlightIntensity.value
  }

  set moonlightIntensity(value: number) {
    this.context.nightSky.moonlightIntensity.value = value
  }

  /**
   * How much of the sky clouds cover over the scene, 0 (clear, the default) to 1 (an unbroken overcast): the covered
   * share of the sky's light, the haze's and the skylight on surfaces becomes a deck's diffuse light
   * (`OVERCAST_DIFFUSE_TRANSMITTANCE` of the light above it), and the sun's disc, the Moon, the stars and the moonlight
   * fade. The sun's direct light on surfaces is left to the sun shadows. Set by whatever draws the clouds
   * (`@earthkit/clouds` while installed); a uniform, so change it at any time.
   */
  get sunOcclusion(): number {
    return this.context.sunOcclusion.value
  }

  set sunOcclusion(value: number) {
    this.context.sunOcclusion.value = Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0
  }

  /**
   * The top of that cloud deck above the ellipsoid, metres. Default: 8000. A camera above it sees the sky, the sun, the
   * stars and the haze clear (fading over the last 500 m), while the ground under it stays in the overcast's light.
   */
  get overcastTopMeters(): number {
    return this.context.overcastTopKilometers.value * 1000
  }

  set overcastTopMeters(value: number) {
    if (!Number.isFinite(value)) throw new Error(`Atmosphere: overcastTopMeters must be a finite number of metres, got ${String(value)}.`)

    this.context.overcastTopKilometers.value = value / 1000
  }

  /** The height fog: its settings change at any time (`atmosphere.heightFog.set({ visibilityMeters: 500 })`). */
  get heightFog(): HeightFog {
    return this.context.heightFog
  }

  /** Unit vector towards the sun in ECEF, as of the last `update`. Read-only. */
  get sunDirectionECEF(): ReturnType<typeof getSunDirectionECEF> {
    return this.context.sunDirection.value
  }

  /** Time the lookup textures took to generate (or load from the cache), in milliseconds, or null before they are ready. */
  get generationTimeMilliseconds(): number | null {
    return this.context.textures.generationTimeMilliseconds
  }

  /** Animation frames the lookup textures took to generate (or load), or null before they are ready. */
  get generationFrames(): number | null {
    return this.context.textures.generationFrames
  }

  /** Whether the lookup textures were loaded from the cache instead of generated. */
  get loadedFromCache(): boolean {
    return this.context.textures.loadedFromCache
  }

  /** Whether the lookup textures came from `AtmosphereOptions.precomputedTextures` instead of being generated. */
  get loadedFromPrecomputed(): boolean {
    return this.context.textures.loadedFromPrecomputed
  }

  /**
   * Starts generating the lookup textures on this renderer (or loading them from `cache`), spending about
   * `context.textures.budgetMillisecondsPerFrame` of GPU time per frame (see `ready` and
   * `generationTimeMilliseconds`). Until they are ready the stand-in sky shows (`standInSky`), or, without it, neutral sunlight and no sky.
   * Nothing else on the renderer changes, so the returned undo function has nothing to restore; the
   * textures are kept until `dispose`, since generating them again would cost the same.
   */
  install(renderer: WebGPURenderer): () => void {
    this.renderer = renderer
    this.warnAboutDepthBuffer(renderer)
    if (this.ready === null) this.startLoad(renderer)

    return () => {}
  }

  /**
   * Whether `setParameters` can take these parameters live: they differ from the atmosphere's only in the haze
   * (`HAZE_PARAMETERS`, which `AtmosphereParameters.fromVisibility` and `fromAerosol` set).
   */
  canSetParameters(parameters: AtmosphereParameters): boolean {
    return fieldsBeyondHaze(this.parameters, parameters).length === 0
  }

  /**
   * A new haze, live (`HAZE_PARAMETERS`: a new visibility or kind of aerosol from `AtmosphereParameters.fromVisibility` or
   * `fromAerosol`): the lookup textures for it load aside while the sky on screen stays (`reload` with `keepSky`: the cache
   * or a matching precomputed file serve them when they can), then the textures and the haze's uniforms change together,
   * within one frame. The shaders read the haze from uniforms, so neither the sky's nor the lit materials' compile. Its
   * fields reach the atmosphere's own `parameters` then (at once before `install` or during a first load). Throws,
   * naming the fields, when other fields differ: those are compiled in, so they take a new `Atmosphere` (in React,
   * remount `<Atmosphere>` with a `key`).
   */
  setParameters(parameters: AtmosphereParameters): void {
    const fields = fieldsBeyondHaze(this.parameters, parameters)

    if (fields.length > 0) {
      throw new Error(
        `Atmosphere.setParameters: only the haze (${HAZE_PARAMETERS.join(', ')}) changes live, and ${fields.join(', ')} differ too. Make a new Atmosphere with these parameters (in React, remount <Atmosphere> with a key).`,
      )
    }

    // The same haze again: nothing, unless it waits for a load that failed (then this tries again).
    if (sameHaze(this.pendingHaze ?? this.parameters, parameters) && (this.pendingHaze === null || this.generationRunning)) return

    const haze = {} as Haze

    copyHaze(parameters, haze)
    this.pendingHaze = haze
    this.restartLoad(true)
  }

  /** A haze from `setParameters` that waits for its textures, loading aside; null once they are in. */
  protected pendingHaze: Haze | null = null

  /** Puts the waiting haze into the parameters and the uniforms (`AtmosphereModel.updateHaze`). */
  protected applyPendingHaze(): void {
    const haze = this.pendingHaze

    if (haze === null) return

    this.pendingHaze = null
    copyHaze(haze, this.parameters)
    this.context.model.updateHaze()
    this.context.standInSky?.updateHaze()
  }

  /** The second set of textures that loads aside (`AtmosphereReloadOptions.keepSky`), with its own haze; only while it loads. */
  protected staging: { parameters: AtmosphereParameters; model: AtmosphereModel; textures: AtmosphereTextures } | null = null

  /** Lets the staging set go, once its write to the cache (reading it back) has settled. */
  protected releaseStaging(): void {
    const staging = this.staging

    if (staging === null) return

    this.staging = null
    void (staging.textures.storing ?? Promise.resolve()).finally(() => staging.textures.dispose())
  }

  /** The staging set, made or reused, set up for the haze to come. */
  protected prepareStaging(): { parameters: AtmosphereParameters; model: AtmosphereModel; textures: AtmosphereTextures } {
    const live = this.context

    if (this.staging === null) {
      const parameters = copyParameters(this.parameters)
      const model = new AtmosphereModel(parameters)

      this.staging = { parameters, model, textures: new AtmosphereTextures(model) }
    }

    const { parameters, model, textures } = this.staging

    copyHaze(this.pendingHaze ?? this.parameters, parameters)
    model.updateHaze()
    model.hardwareFiltering = live.model.hardwareFiltering
    textures.setHardwareFiltering(live.model.hardwareFiltering)
    textures.budgetMillisecondsPerFrame = live.textures.budgetMillisecondsPerFrame
    textures.untimedUnitsPerFrame = live.textures.untimedUnitsPerFrame
    textures.maximumGpuWaitMilliseconds = live.textures.maximumGpuWaitMilliseconds

    return this.staging
  }

  /**
   * Loads the lookup textures again, as on a first visit: from the cache, the precomputed file or generation (`options`
   * replace the atmosphere's `cache` and `precomputedTextures`). Nothing is torn down and neither the sky's nor the lit
   * materials' shaders compile (only the small generation passes, as on any load). By default the sky on screen stays
   * until the new textures are swapped in (`keepSky`); with `keepSky: false` they are refilled in place, the scene showing
   * as before they were ready (with the stand-in sky, when on). A pending load is cancelled. `ready` is the new load's.
   * Before `install`, only sets the options.
   */
  reload(options: AtmosphereReloadOptions = {}): void {
    if (options.cache !== undefined) this.textureCache = resolveCache(options.cache)

    if (options.precomputedTextures !== undefined) {
      this.precomputedTextures = options.precomputedTextures
      // The haze it was given for: the one to come, if a `setParameters` waits.
      const forParameters = copyParameters(this.parameters)

      if (this.pendingHaze !== null) copyHaze(this.pendingHaze, forParameters)

      this.precomputedTexturesKey = createAtmosphereCacheKey(forParameters, true)
    }

    this.restartLoad(options.keepSky ?? true)
  }

  /** Cancels a pending load and starts another, aside (`keepSky`, while a sky shows) or in place. */
  protected restartLoad(keepSky: boolean): void {
    const renderer = this.renderer

    if (renderer === null || this.ready === null) {
      this.applyPendingHaze()

      return
    }

    this.generation?.abort()
    if (keepSky && this.context.texturesReady.value === 1) {
      this.startLoad(renderer, true)

      return
    }

    this.applyPendingHaze()
    this.releaseStaging()
    this.context.texturesReady.value = 0
    this.syncStore()
    this.context.standInSky?.restart()
    this.illuminance.reset()
    // Null again until this load is ready, as before the first.
    const textures = this.context.textures

    textures.generationTimeMilliseconds = null
    textures.generationFrames = null
    textures.loadedFromCache = false
    textures.loadedFromPrecomputed = false
    this.startLoad(renderer, false)
  }

  /**
   * Called each time a load started by `install` or `reload` settles (true once the textures are ready), for a host
   * that renders on demand: `<Atmosphere>` sets it to draw a frame. Default: none.
   */
  onLoad: ((ready: boolean) => void) | null = null

  /** Starts a load, reporting its end to `onLoad`. */
  protected startLoad(renderer: WebGPURenderer, aside = false): void {
    const generation = new AbortController()

    this.generation = generation
    const ready = this.generate(renderer, generation.signal, aside)

    this.ready = ready
    void ready.then(loaded => {
      if (this.ready === ready) this.onLoad?.(loaded)
    })
  }

  /** True from `install` (or `reload`) until the lookup textures are ready, or their generation failed or was aborted. */
  get generating(): boolean {
    return this.generationRunning
  }

  protected generationRunning = false

  /**
   * Loads the lookup textures: into the ones on screen, or `aside` into the staging set, then copied in with the waiting
   * haze's uniforms in the same task, so the frame after shows both together.
   */
  protected async generate(renderer: WebGPURenderer, signal: AbortSignal, aside = false): Promise<boolean> {
    this.generationRunning = true
    try {
      await renderer.init()
      if (signal.aborted) return false

      this.context.prepare(renderer)
      const staging = aside ? this.prepareStaging() : null
      const textures = staging?.textures ?? this.context.textures
      const parameters = staging?.parameters ?? this.parameters
      const source = this.precomputedTextures
      // Given for another haze (`setParameters`): it cannot serve these parameters, so it is not downloaded at all.
      const serves = source !== null && this.precomputedTexturesKey === createAtmosphereCacheKey(parameters, true)
      const precomputed = !serves ? null : () => this.loadPrecomputedTextures(source, signal, parameters)
      const milliseconds = await textures.generate(renderer, signal, { cache: this.textureCache, precomputed })

      // Aborted after the textures finished (a `reload` meanwhile): the new load owns them now.
      if (milliseconds === null || signal.aborted) return false

      if (staging !== null) {
        this.context.textures.copyFrom(renderer, staging.textures)
        // Its memory goes once the cache has read it back (the copy is queued on the GPU first); the next load aside makes
        // another. The CPU skylight keeps the last until the read-back below replaces it.
        this.releaseStaging()
        this.applyPendingHaze()
      }

      this.context.texturesReady.value = 1
      this.syncStore()
      // The skylight's CPU copy (4 KB). Sunlight on the CPU needs no texture. A failure here leaves the
      // rendering intact: only `getSunAndSkyIlluminance` goes without skylight.
      if (signal.aborted) return false

      try {
        await this.illuminance.readBack(renderer, this.context, signal)
      } catch (error) {
        console.warn('Atmosphere: reading the skylight back to the CPU failed; getSunAndSkyIlluminance has no skylight.', error)
      }

      return !signal.aborted
    } catch (error) {
      console.error('Atmosphere: generating the lookup textures failed.', error)
      if (aside && !signal.aborted) this.releaseStaging()

      return false
    } finally {
      // A `reload` started another load meanwhile: it is still running.
      if (!signal.aborted || this.generation === null) this.generationRunning = false
    }
  }

  protected warnAboutDepthBuffer(renderer: WebGPURenderer): void {
    // A logarithmic depth buffer resolves long ranges well too.
    if (renderer.reversedDepthBuffer || renderer.logarithmicDepthBuffer || warnedAboutDepthBuffer) return

    warnedAboutDepthBuffer = true
    console.warn('Atmosphere: create the renderer with `reversedDepthBuffer: true`, or the haze bands on distant terrain.')
  }

  /**
   * Points the sun and its light for this date, places the Moon and the stars, and adapts the moonlight's brightness to
   * the sun's elevation at the camera (see `NightSky.updateAdaptation`). Cheap. With `standInSky`, also refills the
   * stand-in for the camera and fades it out once the lookup textures are ready.
   *
   * @returns True while the stand-in sky fades, when the host should render another frame.
   */
  update(camera: Camera, date: Date): boolean {
    const sunDirection = getSunDirectionECEF(date, this.context.sunDirection.value)
    const nightSky = this.context.nightSky

    nightSky.update(date, sunDirection)
    camera.updateMatrixWorld()
    const cameraPosition = cameraPositionScratch.setFromMatrixPosition(camera.matrixWorld)

    nightSky.updateAdaptation(cameraPosition, sunDirection)
    this.light.position.copy(sunDirection)
    this.light.updateMatrixWorld()
    const standInSky = this.context.standInSky

    if (standInSky === null || !standInSky.active) return false

    const { ellipsoidRadiiMeters, bottomRadiusMeters } = this.parameters
    const sunZenithCosine = StandInSky.sunZenithCosine(cameraPosition, ellipsoidRadiiMeters, sunDirection)
    const modelPosition = correctPositionForEllipsoid(cameraPosition, ellipsoidRadiiMeters, bottomRadiusMeters, modelPositionScratch)

    return standInSky.update(modelPosition, sunZenithCosine, this.context.texturesReady.value === 1)
  }

  /**
   * Wraps a scene pass: attenuates and hazes geometry, draws the sky and sun where depth is the
   * background, and returns an opaque color. Pass the scene camera: in a post-processing pass the
   * renderer's own camera is the full-screen quad's, which would point every sky ray the wrong way.
   */
  createAerialPerspective(colorNode: Node, depthNode: Node, camera: Camera, options: AerialPerspectiveOptions = {}): Node {
    const { volume = this.aerialPerspectiveVolume, lightShafts = this.lightShafts, ...rest } = options

    return new AerialPerspectiveNode(this.context, colorNode as Node<'vec4'>, depthNode as Node<'vec4'>, {
      ...rest,
      camera,
      volume,
      lightShafts,
    })
  }

  /**
   * A `backdropNode` for a render pipeline someone else owns, such as @aeronautic/core's `volume_pass`:
   * given the opaque scene's colour and depth, it returns them with aerial perspective and the sky
   * (`createAerialPerspective`). Effects drawn over it see the hazed scene through them, and are hazed
   * themselves with `createAerialPerspectiveAlongRay`.
   *
   * @example
   * const split = volume_pass(scene, camera, { backdropNode: atmosphere.createBackdropNode(camera) })
   * renderPipeline.outputNode = split.output
   */
  createBackdropNode(camera: Camera, options: AerialPerspectiveOptions = {}): (scene: SceneBackdrop) => Node<'vec4'> {
    return ({ color, depth }) => this.createAerialPerspective(color, depth, camera, options) as Node<'vec4'>
  }

  /**
   * Aerial perspective for transparent and volumetric effects, which the opaque scene's
   * `createAerialPerspective` cannot see: a function to call in the effect's shader with the distance from
   * the camera to the light along the pixel's ray. Light from that far reaches the camera multiplied by
   * `transmittance`, plus `radiance` scattered in between. For premultiplied colour (`rgb`, coverage `a`):
   * `rgb * transmittance + radiance * a`.
   *
   * The ray defaults to the rendered pixel's (`screenUV`). Pass `worldDirection` (unit, ECEF axes) when the
   * effect knows its own ray, for example per sample of a march over kilometres; it may be called inside
   * loops.
   *
   * @param camera The camera the effect is seen from. Default: the camera being rendered (right for any
   *   pass drawn with the scene camera, such as @aeronautic's volume pass).
   */
  createAerialPerspectiveAlongRay(camera?: Camera): AerialPerspectiveAlongRay {
    let cameraNodes: AtmosphereCameraNodes | null = null
    // With a given camera, the pixel's ray comes from that camera too, not from whichever is being rendered.
    const { projectionMatrixInverse, worldMatrix } =
      camera === undefined ? { projectionMatrixInverse: cameraProjectionMatrixInverse, worldMatrix: cameraWorldMatrix } : createScreenCameraNodes(camera)

    return (distanceMeters, worldDirection) => {
      cameraNodes ??= this.context.createCameraNodes(camera)
      const direction = worldDirection ?? viewToWorldDirection(screenViewDirection(screenUV, projectionMatrixInverse), worldMatrix)

      return this.context.getAerialPerspective(cameraNodes, direction, distanceMeters.div(LENGTH_UNIT_METERS))
    }
  }

  /**
   * Sunlight and skylight at an ECEF point, on the CPU, with the sun of the last `update`: in the scene's
   * scaled units (divide by `parameters.getLuminanceScale()` for lux). Sunlight is available at once;
   * skylight once `ready` has settled (`skyAvailable`). Cheap: a few thousand flops.
   *
   * Before the lookup textures are ready the shaders light with unattenuated sunlight and a fallback
   * skylight (`FALLBACK_SKY_SHARE`), while this already gives the attenuated sunlight and no skylight: an
   * effect lit from here matches the terrain once `ready` has settled.
   *
   * @param positionMeters ECEF position.
   */
  getSunAndSkyIlluminance(positionMeters: Vector3, target?: SunAndSkyIlluminance): SunAndSkyIlluminance {
    const sunDirection = this.context.sunDirection.value
    const result = this.illuminance.getSunAndSkyIlluminance(positionMeters, sunDirection, target)
    const sunOcclusion = this.sunOcclusion

    if (sunOcclusion > 0 && result.skyAvailable) {
      // As the shaders do: the covered share of the sky gives the deck's diffuse light.
      const radii = this.context.parameters.ellipsoidRadiiMeters
      const up = upScratch.set(positionMeters.x / radii.x ** 2, positionMeters.y / radii.y ** 2, positionMeters.z / radii.z ** 2).normalize()
      const sunCosine = Math.max(up.dot(sunDirection), 0)
      const { sun, sky } = result

      sky.set(
        getOvercastSkyIlluminance(sky.x, sun.x * sunCosine, 1, sunOcclusion),
        getOvercastSkyIlluminance(sky.y, sun.y * sunCosine, 1, sunOcclusion),
        getOvercastSkyIlluminance(sky.z, sun.z * sunCosine, 1, sunOcclusion),
      )
    }

    return result
  }

  /**
   * Sunlight and skylight at an ECEF point, in a shader (`AtmosphereContext.getSunAndSkyIlluminance`): the
   * same values as `getSunAndSkyIlluminance`, at every fragment, plus the moonlight at night (`moon`, and the moonlit
   * sky in `sky`), which the CPU version leaves out.
   *
   * @param positionKilometers ECEF position in kilometres.
   * @param normal World normal of the lit surface. Default: facing up.
   * @param options `{ overcast: false }` for what lies above the clouds (their own tops): no dimming by `sunOcclusion`.
   */
  getSunAndSkyIlluminanceNode(positionKilometers: Node<'vec3'>, normal?: Node<'vec3'>, options?: SunAndSkyIlluminanceOptions): SunAndSkyIlluminanceNodes {
    return this.context.getSunAndSkyIlluminance(positionKilometers, normal, options)
  }

  /** Cancels a pending generation and releases the GPU textures. A later `install` generates them again. */
  dispose(): void {
    this.generation?.abort()
    this.generation = null
    this.ready = null
    this.context.dispose()
    this.illuminance.reset()
    this.applyPendingHaze()
    this.releaseStaging()
    this.syncStore()
  }
}
