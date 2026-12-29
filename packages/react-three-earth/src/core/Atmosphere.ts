import { Vector3, type Camera } from 'three'
import { cameraProjectionMatrixInverse, cameraWorldMatrix, screenUV } from 'three/tsl'
import type { Node, WebGPURenderer } from 'three/webgpu'

import { AerialPerspectiveNode } from '../atmosphere/AerialPerspectiveNode.js'
import {
  AtmosphereContext,
  correctPositionForEllipsoid,
  type AtmosphereCameraNodes,
  type SunAndSkyIlluminanceNodes,
  type SunAndSkyIlluminanceOptions,
} from '../atmosphere/AtmosphereContext.js'
import { AtmosphereIlluminance, dimSkyUnderOvercast, type SunAndSkyIlluminance } from '../atmosphere/AtmosphereIlluminance.js'
import { HAZE_PARAMETERS, LENGTH_UNIT_METERS } from '../atmosphere/AtmosphereModel.js'
import { AtmosphereLight } from '../atmosphere/AtmosphereLight.js'
import { AtmosphereParameters } from '../atmosphere/AtmosphereParameters.js'
import type { AtmosphereTextureCache } from '../atmosphere/AtmosphereTextureCache.js'
import { encodeAtmosphereTextures, gzipAtmosphereTextures } from '../atmosphere/AtmosphereTextureFile.js'
import { isPlausible, type AtmosphereTextures } from '../atmosphere/AtmosphereTextures.js'
import { getSunDirectionECEF } from '../atmosphere/ephemeris.js'
import { HeightFog } from '../atmosphere/HeightFog.js'
import { NightSky } from '../atmosphere/NightSky.js'
import type { ObjectShadowMap } from '../atmosphere/ObjectShadowMap.js'
import { StandInSky } from '../atmosphere/StandInSky.js'
import { createScreenCameraNodes, screenViewDirection, viewToWorldDirection } from './screenNodes.js'
import { createStore, type Store } from './store.js'
import type {
  AerialPerspectiveAlongRay,
  AerialPerspectiveOptions,
  AtmosphereFeatures,
  AtmosphereOptions,
  AtmosphereReloadOptions,
  SceneBackdrop,
} from './atmosphereSupport/atmosphereTypes.js'
import { HazeStaging } from './atmosphereSupport/HazeStaging.js'
import { copyHaze, copyParameters, fieldsBeyondHaze, sameHaze } from './atmosphereSupport/hazeParameters.js'
import { PrecomputedTextures } from './atmosphereSupport/PrecomputedTextures.js'
import { resolveCache, warnAboutDepthBuffer } from './atmosphereSupport/atmosphereSetup.js'

export type {
  AerialPerspectiveAlongRay,
  AerialPerspectiveOptions,
  AtmosphereFeatures,
  AtmosphereOptions,
  AtmosphereReloadOptions,
  SceneBackdrop,
} from './atmosphereSupport/atmosphereTypes.js'

let warnedAboutStandInSky = false

const cameraPositionScratch = /*#__PURE__*/ new Vector3()
const modelPositionScratch = /*#__PURE__*/ new Vector3()

/**
 * Physically based sky, sun light and aerial perspective: Bruneton's precomputed atmospheric scattering (2017), with
 * lookup textures generated on the GPU at startup and no network fetches. `light` is the sun (`Earth.setAtmosphere` adds
 * it to the scene), `createAerialPerspective` the post-processing node that draws the sky and hazes distant geometry, and
 * `update` points the sun for a date, every frame. Sunlight at the top of the atmosphere is about 1.5, so an exposure of
 * about 10 suits daylight. Create the renderer with `reversedDepthBuffer: true`, or far haze bands.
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
      starFieldRevision: this.context.nightSky.starFieldRevision,
      heightFog: this.context.heightFog.enabled,
      objectShadows: this.context.objectShadows.enabled,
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
    objectShadows = { enabled: false },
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
    this.precomputed = new PrecomputedTextures(precomputedTextures ?? null, parameters)
    this.hazeStaging = new HazeStaging(this.context)
    this.context.heightFog.onChange = this.context.nightSky.onStarFieldChange = () => this.syncStore()
    this.objectShadows.set(objectShadows)
    this.objectShadows.onChange = () => this.syncStore()
    this.store = createStore(this.computeFeatures())
  }

  /** `AtmosphereOptions.precomputedTextures`, the parameters it serves, and its bytes once downloaded. */
  protected readonly precomputed: PrecomputedTextures

  /** A haze from `setParameters` waiting for its textures, and the set they load into aside. */
  protected readonly hazeStaging: HazeStaging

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
    const { renderer, ready } = this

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
   * (`OVERCAST_DIFFUSE_TRANSMITTANCE` of the light above it), and the sun's disc, the Moon and the moonlight fade; so do the
   * sky behind and the stars, where nothing draws the clouds (`drawnCloudShare`). The sun's direct light on surfaces is
   * left to the sun shadows. `@earthkit/clouds` sets it while installed; a uniform, so change it at any time.
   */
  get sunOcclusion(): number {
    return this.context.sunOcclusion.value
  }

  set sunOcclusion(value: number) {
    this.context.sunOcclusion.value = Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0
  }

  /**
   * How much of the clouds `sunOcclusion` describes is drawn over the sky, 0 (none, the default) to 1 (all of it). The
   * background shows a deck's flat grey for the rest only, so the sky a sea mirrors stays clear between drawn clouds, as do the stars and
   * the sky but for the haze near the horizon; the haze and the light on surfaces take the whole overcast either way. `@earthkit/clouds` sets it while installed.
   */
  get drawnCloudShare(): number {
    return this.context.drawnCloudShare.value
  }

  set drawnCloudShare(value: number) {
    this.context.drawnCloudShare.value = Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0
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

  /**
   * The shadows that meshes with `castShadow` and the map style's 3D buildings cast from the sun, off by default:
   * `atmosphere.objectShadows.set({ distanceMeters: 1000 })` turns them on, and their settings change at any time.
   */
  get objectShadows(): ObjectShadowMap {
    return this.context.objectShadows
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
   * A new haze, live (`HAZE_PARAMETERS`, from `AtmosphereParameters.fromVisibility` or `fromAerosol`): the lookup textures
   * for it load aside while the sky on screen stays (`reload` with `keepSky`), then textures and uniforms change together
   * within one frame, with no shader compile. Its fields reach `parameters` then (at once before `install` or during a first
   * load). Throws, naming the fields, when other fields differ: those are compiled in and take a new `Atmosphere` (in
   * React, remount `<Atmosphere>` with a `key`).
   */
  setParameters(parameters: AtmosphereParameters): void {
    const fields = fieldsBeyondHaze(this.parameters, parameters)

    if (fields.length > 0) {
      throw new Error(
        `Atmosphere.setParameters: only the haze (${HAZE_PARAMETERS.join(', ')}) changes live, and ${fields.join(', ')} differ too. Make a new Atmosphere with these parameters (in React, remount <Atmosphere> with a key).`,
      )
    }

    // The same haze again: nothing, unless it waits for a load that failed (then this tries again).
    const pending = this.hazeStaging.pending

    if (sameHaze(pending ?? this.parameters, parameters) && (pending === null || this.generationRunning)) return

    this.hazeStaging.wait(parameters)
    this.restartLoad(true)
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
      // The haze it was given for: the one to come, if a `setParameters` waits.
      const forParameters = copyParameters(this.parameters)

      if (this.hazeStaging.pending !== null) copyHaze(this.hazeStaging.pending, forParameters)

      this.precomputed.set(options.precomputedTextures, forParameters)
    }

    this.restartLoad(options.keepSky ?? true)
  }

  /** Cancels a pending load and starts another, aside (`keepSky`, while a sky shows) or in place. */
  protected restartLoad(keepSky: boolean): void {
    const renderer = this.renderer

    if (renderer === null || this.ready === null) {
      this.hazeStaging.applyPending()

      return
    }

    this.generation?.abort()
    if (keepSky && this.context.texturesReady.value === 1) {
      this.startLoad(renderer, true)

      return
    }

    this.hazeStaging.applyPending()
    this.hazeStaging.release()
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
      const staging = aside ? this.hazeStaging.prepare() : null
      const textures = staging?.textures ?? this.context.textures
      const parameters = staging?.parameters ?? this.parameters
      // Given for another haze (`setParameters`): it cannot serve these parameters, so it is not downloaded at all.
      const precomputed = this.precomputed.loaderFor(parameters, signal)
      const milliseconds = await textures.generate(renderer, signal, { cache: this.textureCache, precomputed })

      // Aborted after the textures finished (a `reload` meanwhile): the new load owns them now.
      if (milliseconds === null || signal.aborted) return false

      return await this.finishLoad(renderer, signal, staging)
    } catch (error) {
      console.error('Atmosphere: generating the lookup textures failed.', error)
      if (aside && !signal.aborted) this.hazeStaging.release()

      return false
    } finally {
      // A `reload` started another load meanwhile: it is still running.
      if (!signal.aborted || this.generation === null) this.generationRunning = false
    }
  }

  /** Copies a set loaded aside in with its haze, marks the textures ready and reads the skylight back to the CPU. */
  protected async finishLoad(renderer: WebGPURenderer, signal: AbortSignal, staging: { textures: AtmosphereTextures } | null): Promise<boolean> {
    if (staging !== null) {
      this.context.textures.copyFrom(renderer, staging.textures)
      // Its memory goes once the cache has read it back (the copy is queued on the GPU first); the next load aside makes
      // another. The CPU skylight keeps the last until the read-back below replaces it.
      this.hazeStaging.release()
      this.hazeStaging.applyPending()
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
  }

  protected warnAboutDepthBuffer(renderer: WebGPURenderer): void {
    warnAboutDepthBuffer(renderer)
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
   * Aerial perspective for transparent and volumetric effects, which `createAerialPerspective` cannot see: call it in the
   * effect's shader with the distance from the camera to the light along the pixel's ray. That light reaches the camera
   * times `transmittance`, plus `radiance` scattered in between; for premultiplied colour, `rgb * transmittance + radiance *
   * a`. The ray defaults to the rendered pixel's (`screenUV`); pass `worldDirection` (unit, ECEF axes) when the effect
   * knows its own ray, for example per sample of a march. It may be called inside loops.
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
    const result = this.illuminance.getSunAndSkyIlluminance(positionMeters, this.context.sunDirection.value, target)

    // As the shaders do: the covered share of the sky gives the deck's diffuse light.
    dimSkyUnderOvercast(result, positionMeters, this.context)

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
    this.hazeStaging.applyPending()
    this.hazeStaging.release()
    this.syncStore()
  }
}
