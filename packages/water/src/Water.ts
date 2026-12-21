import { PLUGIN_API_VERSION, type PluginContext, type PluginFrame, type StatefulPlugin } from '@earthkit/globe/plugin'
import { type Earth } from '@earthkit/globe'
import { Color, Vector3, type Camera, type Object3D } from 'three'
import { uniform } from 'three/tsl'
import type { WebGPURenderer } from 'three/webgpu'

import { type WaterGpuTimes } from './gpuTimes.js'
import { bubbleCloudAlbedo, surfaceMeanSquareSlope } from './optics.js'
import { WaveInteraction, type WavePressure, type WavePressureOptions } from './waves/WaveInteraction.js'
import { WaveMesh } from './waves/WaveMesh.js'
import { type WaveMeshGroundSource } from './waves/waveMeshDefinitions.js'
import { WaveBathymetry, type WaterBathymetry } from './waves/WaveBathymetry.js'
import { WaveBuoyancy, type WaveBuoyancyHull, type WaveBuoyancyOptions } from './waves/WaveBuoyancy.js'
import { WaveProbe, type WaveProbeOptions } from './waves/WaveProbe.js'
import { WaveProbePool } from './waves/WaveProbePool.js'
import { WaveSurface } from './waves/WaveSurface.js'
import { WATER_PRESETS } from './presets.js'
import {
  type WaterSettings,
  type WaterOptions,
  type WaterQuality,
  WATER_QUALITY_LEVELS,
  ADAPTIVE_QUALITY_ORDER,
  WATER_SLOW_FRAME_SECONDS,
  WATER_SLOW_SECONDS,
  ADAPTIVE_SETTLE_SECONDS,
  isSoftwareRenderer,
  detectWaterQuality,
  type WaterFeature,
  type WaterSnapshot,
  type WaterState,
} from './waterSettings.js'
import { WaterGpuTimer } from './waterGpuTimer.js'
import { WaterShading } from './waterShading.js'
import { WaterSunlight } from './waterSunlight.js'
import { DEFAULT_FLAT_MAP_COLOR, DEFAULT_SEAFLOOR_COLOR, resolveState, seaStateOf } from './waterState.js'

/** Light crossing the surface twice, down to the seafloor and back up, keeps about half. */
const SURFACE_TRANSMITTANCE = 0.5
/** Below this share of its light the seafloor no longer shows through the water: no refraction or caustics past it. */
const SEAFLOOR_VISIBLE_SHARE = 0.002
/** The glitter's clock wraps this often, seconds, to stay exact in 32-bit floats. */
const GLITTER_PERIOD_SECONDS = 1000

/**
 * A physically based sea for the terrain, as a plugin: install it with `earth.addPlugin(water)` or `<Water>` from
 * `@earthkit/water/react`. It shades wherever `terrainWaterMask` says the terrain is water: colour from the water's optics,
 * gloss from the wind, FFT waves near the camera, a map colour on the flat map. `setSettings` updates uniforms only (no
 * shader rebuild, no tile reload). Design: `docs/spike/SPIKE.md`, "Water: the plugin".
 *
 * @example
 * ```ts
 * import { Water } from '@earthkit/water'
 *
 * const water = new Water({ preset: 'open-ocean', waves: true })
 * earth.addPlugin(water)
 * water.setSettings({ ...water.settings, windSpeedMetersPerSecond: 15 })
 * ```
 */
export class Water implements StatefulPlugin<WaterSnapshot> {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  protected settingsValue: WaterSettings
  protected stateValue!: WaterState
  protected snapshot!: WaterSnapshot
  protected readonly stateListeners = new Set<(state: WaterSnapshot) => void>()
  /** The features a part switched, over what the settings say: `setSettings` keeps them. */
  protected readonly featureOverrides: Partial<Record<WaterFeature, boolean>> = {}
  protected earth: Earth | null = null
  /** The sun as the sea sees it: its uniforms, followed every frame. */
  protected readonly sunlight = new WaterSunlight(() => this.earth)
  /** The seafloor from elevation tiles (`bathymetry`), or null. */
  protected bathymetry: WaveBathymetry | null = null
  protected bathymetryKey = ''
  protected bathymetryCreateWorker: WaterBathymetry['createWorker']
  protected addObject: ((object: Object3D) => () => void) | null = null
  protected removeBathymetryObject: (() => void) | null = null

  protected readonly albedo = uniform(new Color())
  protected readonly roughness = uniform(0)
  protected readonly whitecaps = uniform(0)
  protected readonly imageryOpacity = uniform(0)
  protected readonly flatMapColor = uniform(new Color())
  /** 1 to show `flatMapColor` on the flat map, 0 to keep the ground's colour there. */
  protected readonly flatMapColorWeight = uniform(1)
  protected readonly depthWeight = uniform(0)
  protected readonly seaLevelMeters = uniform(0)
  protected readonly seafloorAlbedo = uniform(new Color())
  /** The deepest the seafloor shows through the water, metres: where its light falls under `SEAFLOOR_VISIBLE_SHARE`. */
  protected readonly seafloorVisibleDepthMeters = uniform(0)
  /** The caustics' strength (`caustics`): 1 physical, 0 none. */
  protected readonly causticStrength = uniform(1)
  /** 0 for a fixed `color`, which draws the sea as given. */
  protected readonly surfZoneWeight = uniform(1)
  protected readonly diffuseAttenuation = uniform(new Vector3())
  /** The colour of sunlight scattered back out of the water after a metre through it: the faint glow of faces turned to the camera. */
  protected readonly scatterColor = uniform(new Color())
  /** The colour of sunlight through a crest lit from behind: its turquoise. */
  protected readonly crestColor = uniform(new Color())
  /** The colour of the bubble cloud under a breaking crest, seen through the water above it (`bubbleCloudAlbedo`). */
  protected readonly bubbleColor = uniform(new Color())
  /** The waves' clock for the glitter's flashes, seconds, wrapped every `GLITTER_PERIOD_SECONDS`. */
  protected readonly glitterTime = uniform(0)
  /** 1 when `roughness` is fixed: the drawn waves then do not change it. */
  protected readonly fixedRoughnessWeight = uniform(0)
  /** The surface's whole slope variance from the wind (Cox & Munk): drawn waves carry part of it, roughness the rest. */
  protected readonly meanSquareSlope = uniform(0)
  /** The sea near the camera as geometry moved by the waves (GPU path only). */
  readonly waveMesh: WaveMesh
  /** The waves pressures make on the mesh (boats' wakes): see `createWavePressure`. */
  readonly waveInteraction: WaveInteraction
  /** The waves, simulated on the GPU under WebGPU (with foam on the breaking crests), else on the CPU, and laid under the camera. */
  readonly waveSurface: WaveSurface
  /** The sea's shading, as node graphs (`createShading`). */
  protected readonly shading: WaterShading
  protected qualityValue: WaterQuality
  /** `quality: 'auto'`: the first frame may still find a software renderer. */
  protected readonly autoQuality: boolean
  protected adaptiveQuality: boolean
  /** Whether the waves simulated last frame: on WebGL2, what `adaptiveQuality` judges. */
  protected wavesAnimated = false
  /** Whether the quality level draws the wave mesh. */
  protected meshAllowed = true
  /** Seconds since the last change of quality, and the slow seconds counted since. */
  protected secondsSinceQualityChange = 0
  protected slowSeconds = 0
  protected averageFrameSeconds = 0
  protected checkedRenderer = false

  protected pausesOutOfViewValue = true
  /** Whether the waves rested last frame (`pausesOutOfView`). */
  protected resting = false
  protected readonly probes = new Set<WaveProbe>()
  /** The probes' shared buffers: one dispatch and one read-back a frame for all of them. */
  protected probePoolValue: WaveProbePool | null = null
  protected readonly buoyancies = new Set<WaveBuoyancy>()
  /** The compute passes' GPU times (`gpuTimes`). */
  protected readonly gpuTimer: WaterGpuTimer

  constructor({ name = 'water', quality = 'auto', adaptiveQuality = true, ...settings }: WaterOptions = {}) {
    if (typeof name !== 'string' || name.length === 0) throw new Error('Water: give it a non-empty `name`, or leave it out for "water".')

    if (quality !== 'auto' && !Object.hasOwn(WATER_QUALITY_LEVELS, quality)) {
      throw new Error(`Water: quality must be 'auto', 'high', 'low' or 'minimal', got ${String(quality)}.`)
    }

    this.name = name
    this.autoQuality = quality === 'auto'
    this.adaptiveQuality = adaptiveQuality
    this.qualityValue = quality === 'auto' ? detectWaterQuality() : quality
    const level = WATER_QUALITY_LEVELS[this.qualityValue]

    this.meshAllowed = level.mesh
    this.waveSurface = new WaveSurface({ computeGridSize: level.computeGridSize, framesPerSimulationStep: level.framesPerSimulationStep, detail: level.detail })
    this.settingsValue = {}
    this.shading = this.createShading()
    this.waveInteraction = new WaveInteraction(this.waveSurface, level.interactionGridSize)
    this.waveMesh = new WaveMesh(this.waveSurface, (waves, ground, view) => this.shading.meshShading(waves, ground, view), {
      resolution: level.meshResolution,
      interaction: this.waveInteraction,
    })
    this.gpuTimer = new WaterGpuTimer({
      waveSurface: this.waveSurface,
      waveMesh: this.waveMesh,
      waveInteraction: this.waveInteraction,
      probePool: () => this.probePoolValue,
    })
    this.setSettings(settings)
  }

  /** The node graphs of the sea's colour, light and roughness, over this plugin's uniforms: override to shade it otherwise. Called while constructing: a subclass's own fields are not set yet. */
  protected createShading(): WaterShading {
    return new WaterShading({
      name: this.name,
      waveSurface: this.waveSurface,
      waveMesh: () => this.waveMesh,
      sunShadow: plane => this.sunlight.shadow(plane),
      albedo: this.albedo,
      roughness: this.roughness,
      whitecaps: this.whitecaps,
      imageryOpacity: this.imageryOpacity,
      flatMapColor: this.flatMapColor,
      flatMapColorWeight: this.flatMapColorWeight,
      depthWeight: this.depthWeight,
      seaLevelMeters: this.seaLevelMeters,
      seafloorAlbedo: this.seafloorAlbedo,
      seafloorVisibleDepthMeters: this.seafloorVisibleDepthMeters,
      causticStrength: this.causticStrength,
      sunUnderWater: this.sunlight.sunUnderWater,
      causticFocusing: this.sunlight.causticFocusing,
      directSunShare: this.sunlight.directSunShare,
      surfZoneWeight: this.surfZoneWeight,
      diffuseAttenuation: this.diffuseAttenuation,
      scatterColor: this.scatterColor,
      crestColor: this.crestColor,
      bubbleColor: this.bubbleColor,
      sunInPlane: this.sunlight.sunInPlane,
      glitterTime: this.glitterTime,
      sunIlluminance: this.sunlight.sunIlluminance,
      fixedRoughnessWeight: this.fixedRoughnessWeight,
      meanSquareSlope: this.meanSquareSlope,
    })
  }

  /**
   * The quality level it draws at: `WaterOptions.quality` with `'auto'` resolved, lowered by `adaptiveQuality` while
   * frames run slow.
   */
  get quality(): WaterQuality {
    return this.qualityValue
  }

  /**
   * Draws at another quality level from now on, everything at once: the simulation's size and pace, the mesh and its
   * resolution, the close-up detail. A level picked here stays: it turns `adaptiveQuality` off.
   */
  setQuality(quality: WaterQuality): void {
    if (!Object.hasOwn(WATER_QUALITY_LEVELS, quality)) throw new Error(`Water: quality must be 'high', 'low' or 'minimal', got ${String(quality)}.`)

    this.adaptiveQuality = false
    this.applyQuality(quality)
  }

  /** Switches to a quality level (for `setQuality` and `adaptiveQuality`). */
  protected applyQuality(quality: WaterQuality): void {
    const level = WATER_QUALITY_LEVELS[quality]

    this.qualityValue = quality
    this.meshAllowed = level.mesh
    this.waveSurface.setLevel(level)
    this.waveMesh?.setResolution(level.meshResolution)
    this.waveInteraction?.setGridSize(level.interactionGridSize)
    this.secondsSinceQualityChange = 0
    this.slowSeconds = 0
    this.commitState()
  }

  /**
   * Watches the frame time for `adaptiveQuality`, and on the first frame looks for a software renderer for `'auto'`:
   * lowers the quality a level when frames stay slow, saying so on the console.
   */
  protected adaptQuality(deltaSeconds: number, renderer: WebGPURenderer | undefined, costlyPartDrawn = this.waveMesh.mesh.visible): void {
    if (this.checkRenderer(renderer)) return

    // A frame after a pause (a hidden tab, a demand frame loop) says nothing about the frame rate.
    if (!this.adaptiveQuality || !(deltaSeconds > 0) || deltaSeconds > 0.5) return

    // Judged only while the sea's costly part draws: slow frames over land or from high up are not the sea's.
    if (!costlyPartDrawn) {
      this.slowSeconds = 0

      return
    }

    this.secondsSinceQualityChange += deltaSeconds
    if (this.secondsSinceQualityChange < ADAPTIVE_SETTLE_SECONDS) {
      this.averageFrameSeconds = deltaSeconds

      return
    }

    // About half a second's memory.
    this.averageFrameSeconds += (deltaSeconds - this.averageFrameSeconds) * Math.min(1, deltaSeconds / 0.5)
    this.slowSeconds = this.averageFrameSeconds > WATER_SLOW_FRAME_SECONDS ? this.slowSeconds + deltaSeconds : 0
    if (this.slowSeconds < WATER_SLOW_SECONDS) return

    const step = ADAPTIVE_QUALITY_ORDER.indexOf(this.qualityValue)
    const lower = step < 0 ? undefined : ADAPTIVE_QUALITY_ORDER[step + 1]

    if (lower === undefined) {
      this.slowSeconds = 0

      return
    }

    const milliseconds = Math.round(this.averageFrameSeconds * 1000)

    this.applyQuality(lower)
    console.info(`Water: frames took ${milliseconds} ms, so the sea now draws at quality '${lower}'. Pass adaptiveQuality: false to keep the quality given.`)
  }

  /** On the first frame with a renderer, for `'auto'`: drops to `'minimal'` on a software renderer; true when it did. */
  protected checkRenderer(renderer: WebGPURenderer | undefined): boolean {
    if (this.checkedRenderer || renderer === undefined) return false

    this.checkedRenderer = true
    if (!this.autoQuality || this.qualityValue === 'minimal' || !isSoftwareRenderer(renderer)) return false

    this.applyQuality('minimal')
    console.info("Water: the renderer draws in software (no GPU), so the sea draws at quality 'minimal'. Pass quality: 'high' or 'low' to choose.")

    return true
  }

  /** The settings as given (what the preset does not set), as passed to the constructor or `setSettings`. */
  get settings(): Readonly<WaterSettings> {
    return this.settingsValue
  }

  /** The settings resolved over the preset. */
  get state(): WaterState {
    return this.stateValue
  }

  /** The resolved settings and the quality drawn: a new object on each change, so it can be compared by identity. */
  getState = (): WaterSnapshot => this.snapshot

  /** Calls `listener` with the new state after each change (`setSettings`, `setFeature`, a change of quality); returns the function that stops it. */
  subscribe = (listener: (state: WaterSnapshot) => void): (() => void) => {
    this.stateListeners.add(listener)

    return () => void this.stateListeners.delete(listener)
  }

  /**
   * Turns one of the sea's parts on or off over what the settings say, until `null` gives it back to them: what
   * `<WaterWaves>`, `<WaterWaveMesh>` and `<WaterSeafloor>` do while mounted. `setSettings` keeps it.
   *
   * @example
   * ```ts
   * import { Water } from '@earthkit/water'
   *
   * const water = new Water({ preset: 'breeze' })
   * water.setFeature('waves', true)
   * ```
   */
  setFeature(feature: WaterFeature, enabled: boolean | null): void {
    const previous = this.featureOverrides[feature]

    if (enabled === null) delete this.featureOverrides[feature]
    else this.featureOverrides[feature] = enabled

    try {
      this.setSettings(this.settingsValue)
    } catch (error) {
      if (previous === undefined) delete this.featureOverrides[feature]
      else this.featureOverrides[feature] = previous

      throw error
    }
  }

  /** Builds the state others read from the resolved settings and the quality, and tells them. */
  protected commitState(): void {
    this.snapshot = { ...this.stateValue, quality: this.qualityValue }
    for (const listener of this.stateListeners) listener(this.snapshot)
  }

  /**
   * Replaces the settings: those left out fall back to the preset's. To change one, spread the current ones:
   * `water.setSettings({ ...water.settings, windSpeedMetersPerSecond: 12 })`. Throws, stating the fix, on a value out
   * of range (nothing changes then). Updates uniforms only.
   */
  setSettings(settings: WaterSettings): void {
    const state = resolveState({ ...settings, ...this.featureOverrides })

    this.setBathymetry(settings.bathymetry ?? null)
    this.settingsValue = { ...settings }
    this.stateValue = state
    this.applyOptics(settings, state)
    this.applyWaves(settings, state)
    this.earth?.requestFrame()
    this.commitState()
  }

  /** Sets the colour, seafloor and gloss uniforms from the settings resolved into `state`. */
  protected applyOptics(settings: WaterSettings, state: WaterState): void {
    this.albedo.value.setRGB(...state.albedo)
    this.roughness.value = state.roughness
    this.whitecaps.value = state.whitecapCoverage
    this.imageryOpacity.value = state.imageryOpacity
    const preset = WATER_PRESETS[state.preset]
    const fixedColor = settings.color === undefined ? preset.color : settings.color
    const flatMapColor = settings.flatMapColor === undefined ? (fixedColor ?? DEFAULT_FLAT_MAP_COLOR) : settings.flatMapColor

    this.flatMapColorWeight.value = flatMapColor === null ? 0 : 1
    if (flatMapColor !== null) this.flatMapColor.value.set(flatMapColor)

    this.depthWeight.value = state.depthFromElevation ? 1 : 0
    this.seaLevelMeters.value = settings.seaLevelMeters ?? 0
    this.seafloorAlbedo.value.set(settings.seafloorColor ?? DEFAULT_SEAFLOOR_COLOR).multiplyScalar(SURFACE_TRANSMITTANCE)
    this.surfZoneWeight.value = fixedColor === null ? 1 : 0
    this.diffuseAttenuation.value.set(...state.diffuseAttenuationPerMeter)
    const [red, green, blue] = state.diffuseAttenuationPerMeter

    // The light down to the seafloor and back: exp(-2 K z), the band that reaches farthest.
    this.seafloorVisibleDepthMeters.value = Math.log(1 / SEAFLOOR_VISIBLE_SHARE) / (2 * Math.max(Math.min(red, green, blue), 1e-3))
    this.causticStrength.value = state.caustics
    this.scatterColor.value.setRGB(state.albedo[0] * Math.exp(-red), state.albedo[1] * Math.exp(-green), state.albedo[2] * Math.exp(-blue))
    this.crestColor.value.setRGB(...state.crestTransmittance)
    this.bubbleColor.value.setRGB(...bubbleCloudAlbedo(state.diffuseAttenuationPerMeter))
    const fixedRoughness = settings.roughness === undefined ? preset.roughness : settings.roughness

    this.fixedRoughnessWeight.value = fixedRoughness === null ? 0 : 1
    this.meanSquareSlope.value = surfaceMeanSquareSlope(state.windSpeedMetersPerSecond)
  }

  /** Hands the wind, sea state, surf and seafloor resolved into `state` to the wave surface and mesh. */
  protected applyWaves(settings: WaterSettings, state: WaterState): void {
    this.waveSurface.setWhitecapCoverage(state.whitecapCoverage)
    this.waveSurface.setSurfaceMeanSquareSlope(this.meanSquareSlope.value)
    this.waveSurface.weight.value = state.waves ? 1 : 0
    this.waveMesh.depthWeight.value = state.depthFromElevation ? 1 : 0
    this.waveMesh.seafloorFromShore.value = state.seafloorFromShore ? 1 : 0
    this.waveMesh.seafloorSlope.value = state.seafloorSlope
    this.waveMesh.significantWaveHeightMeters.value = state.significantWaveHeightMeters
    this.waveMesh.setSurf(state.surfHeightMeters, state.surfPeriodSeconds, state.surfDirectionDegrees)
    this.waveSurface.seaLevelMeters = settings.seaLevelMeters ?? 0
    this.waveSurface.setSeed(state.waveSeed)
    this.sunlight.throughClouds = 1 - state.cloudCover
    this.waveSurface.setWind(state.windSpeedMetersPerSecond, state.windDirectionDegrees)
    if (state.waves) this.waveSurface.setSeaState(seaStateOf(state))
  }

  /** Builds the bathymetry's terrain for these options, if they changed (throws, stating the fix, on bad ones). */
  protected setBathymetry(options: WaterBathymetry | null): void {
    // A worker factory has no JSON: compared by reference.
    const key = options === null ? '' : JSON.stringify(options)

    if (key === this.bathymetryKey && options?.createWorker === this.bathymetryCreateWorker) return

    const bathymetry = options === null ? null : new WaveBathymetry(options)

    this.removeBathymetryObject?.()
    this.removeBathymetryObject = null
    this.bathymetry?.dispose()
    this.bathymetry = bathymetry
    this.bathymetryKey = key
    this.bathymetryCreateWorker = options?.createWorker
    if (bathymetry !== null && this.addObject !== null) this.removeBathymetryObject = this.addObject(bathymetry.object)
  }

  install(context: PluginContext): void {
    const { earth } = context

    this.earth = earth
    this.addObject = object => context.addObject(object)
    if (this.bathymetry !== null) this.removeBathymetryObject = context.addObject(this.bathymetry.object)

    context.registerTerrainShading(this.shading.terrainShading())
    context.addObject(this.waveMesh.mesh)
    // The sea's shaders compile in the background: the earth counts them as loading, and draws again once each is ready.
    const hooks = this.waveSurface.compilationHooks

    hooks.onStart = compiled => context.trackLoading(compiled)
    hooks.onReady = () => earth.requestFrame()
    // Animates only while waves can show: not on the flat map, not from high above (the frames stop there too).
    const meshSource: WaveMeshGroundSource = { renderer: undefined, camera: undefined, terrain: null, earth, bathymetry: null }

    context.onUpdate(frame => this.update(earth, frame, meshSource))
    context.onDispose(() => {
      if (this.earth === earth) this.earth = null

      hooks.onStart = null
      hooks.onReady = null
      this.addObject = null
      this.removeBathymetryObject = null
    })
  }

  /** One frame: the quality, the sun, the waves and the mesh (with `meshSource` to fill); true while the waves animate. @hot */
  protected update(earth: Earth, { deltaSeconds, camera, morph, renderer }: PluginFrame, meshSource: WaveMeshGroundSource): boolean {
    this.adaptQuality(deltaSeconds, renderer, this.costlyPartDrawn())
    this.sunlight.follow(earth, this.waveSurface)
    this.sunlight.followShadowMap(earth, this.waveMesh)
    // The gloss follows a new wind on the flat map too, where the waves do not update.
    this.waveSurface.followSeaState()
    this.resting = false
    const animating = this.stateValue.waves && morph < 1 && this.updateWaves(earth, deltaSeconds, camera, renderer)

    this.sunlight.followPlane(this.waveSurface)
    this.wavesAnimated = animating
    this.glitterTime.value = this.waveSurface.timeSeconds % GLITTER_PERIOD_SECONDS
    // The mesh only on the globe: on the way to the flat map the terrain bends away from its plane.
    meshSource.renderer = renderer
    meshSource.camera = camera
    const meshWanted = this.stateValue.waveMesh && this.meshAllowed && morph === 0

    if (this.resting && meshWanted) this.waveMesh.rest()
    else this.updateMesh(earth, meshSource, animating && meshWanted)

    // While the mesh may draw, even with none of its blocks in view this frame: a look at the sky or inland keeps the wakes.
    this.waveInteraction.update(deltaSeconds, renderer, this.waveMesh.cameraNearSurface && this.waveSurface.compute !== null, this.waveMesh.centre.value)
    this.probePoolValue?.update(renderer)
    for (const buoyancy of this.buoyancies) buoyancy.update(deltaSeconds)

    if (renderer !== undefined) this.gpuTimer.measure(renderer)

    return animating
  }

  /** Moves the waves on: their clock alone while no water shows and nothing floats on, reads or presses them (`pausesOutOfView`). @hot */
  protected updateWaves(earth: Earth, deltaSeconds: number, camera: Camera, renderer: WebGPURenderer | undefined): boolean {
    const { terrain } = earth
    const read = this.probes.size > 0 || this.waveInteraction.activePressures.length > 0

    this.resting = this.pausesOutOfViewValue && !read && terrain !== null && !terrain.waterInView
    if (!this.resting) return this.waveSurface.update(deltaSeconds, camera, earth, renderer)

    this.waveSurface.timeSeconds += deltaSeconds

    return false
  }

  /**
   * The sea's costly part: the mesh, or on WebGL2 (no mesh) the CPU's simulation where the mesh would show (not while
   * the GPU's compiles: those frames say nothing of its cost). @hot
   */
  protected costlyPartDrawn(): boolean {
    const surface = this.waveSurface

    return this.waveMesh.mesh.visible || (this.wavesAnimated && surface.compute === null && !surface.computeCompiling && this.waveMesh.cameraNearSurface)
  }

  /**
   * Whether the waves rest, and ask for no frame, while no terrain tile on screen holds water and no probe, boat or
   * pressure needs them. Turn it off for a mesh of your own that samples `waveSurface`.
   */
  get pausesOutOfView(): boolean {
    return this.pausesOutOfViewValue
  }

  set pausesOutOfView(pauses: boolean) {
    this.pausesOutOfViewValue = pauses
    this.earth?.requestFrame()
  }

  /** The bathymetry's tiles and the wave mesh, for a frame in which the mesh is wanted or not. @hot */
  protected updateMesh(earth: Earth, source: WaveMeshGroundSource, meshWanted: boolean): void {
    const { camera, renderer } = source

    // The bathymetry's tiles load only while the mesh, which alone reads them, may show (never on WebGL2).
    if (meshWanted && this.waveMesh.cameraNearSurface && this.waveSurface.compute !== null && renderer !== undefined && camera !== undefined) {
      this.bathymetry?.update(camera, renderer)
    }

    source.terrain = earth.terrain
    source.bathymetry = this.bathymetry
    this.waveMesh.update(meshWanted, source)
  }

  /**
   * The sea's GPU time per pass, milliseconds, as last measured (read every `WATER_GPU_TIME_RESOLVE_FRAMES` frames). All
   * null unless the renderer was created with `trackTimestamp: true` on a device with timestamp queries.
   */
  get gpuTimes(): Readonly<WaterGpuTimes> {
    return this.gpuTimer.times
  }

  /**
   * Samples the sea's height and normal at a few points, to float a boat on the waves: set its points with
   * `probe.setPoints([[longitudeDegrees, latitudeDegrees]])` and read `probe.samples` each frame (they lag a frame or
   * two). It reads what the wave mesh draws; `probe.dispose()` stops it.
   */
  createProbe(options?: WaveProbeOptions): WaveProbe {
    this.probePoolValue ??= new WaveProbePool(this.waveSurface, this.waveMesh)
    const probe = new WaveProbe(this.waveSurface, this.waveMesh, { ...options, onDispose: disposed => this.probes.delete(disposed), pool: this.probePoolValue })

    this.probes.add(probe)
    // The waves may be resting, with no frame to come.
    this.earth?.requestFrame()

    return probe
  }

  /**
   * Floats a hull on the waves: four probes at its corners give its height, pitch and roll, updated every frame (read
   * `buoyancy.state`). `buoyancy.setHull` moves or turns it; `buoyancy.dispose()` stops it.
   */
  createBuoyancy(hull: WaveBuoyancyHull, options?: WaveBuoyancyOptions): WaveBuoyancy {
    const buoyancy = new WaveBuoyancy(this.createProbe({ capacity: 4 }), hull, options, disposed => this.buoyancies.delete(disposed))

    this.buoyancies.add(buoyancy)

    return buoyancy
  }

  /**
   * A pressure on the water that makes waves as it moves (a hull's wake, its Kelvin pattern from deep water's dispersion),
   * drawn on the wave mesh and felt by probes and buoyancy: place and move it with `pressure.setPose(...)` every frame,
   * `pressure.dispose()` to lift it. Its waves show only where the mesh does (WebGPU, below 1.5 km).
   */
  createWavePressure(options: WavePressureOptions): WavePressure {
    this.earth?.requestFrame()

    return this.waveInteraction.createPressure(options)
  }

  inspect(): WaterState {
    return this.stateValue
  }

  /** Frees the wave textures, mesh and probes. Call when the plugin will not be installed again. */
  dispose(): void {
    for (const buoyancy of [...this.buoyancies]) buoyancy.dispose()

    for (const probe of [...this.probes]) probe.dispose()

    this.probePoolValue?.dispose()
    this.probePoolValue = null
    this.waveSurface.dispose()
    this.waveMesh.dispose()
    this.waveInteraction.dispose()
    this.bathymetry?.dispose()
    this.bathymetry = null
  }
}
