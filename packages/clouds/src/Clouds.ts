import { getHeightAboveEllipsoidMeters } from '@earthkit/globe/nodes'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type PluginFrame, type SkyLayerInputs } from '@earthkit/globe/plugin'
import { type Atmosphere, type Earth } from '@earthkit/globe'
import { Vector3, type Camera } from 'three'
import type { Node } from 'three/webgpu'

import type { CloudBand } from './cloudBands.js'
import { type CloudCoverageMap, mappedCoverage } from './CloudCoverageMap.js'
import { createCloudNoiseWorker, loadCloudNoise } from './noise.js'
import {
  CIRRUS_RESOLUTION_SCALE,
  CLOUD_QUALITY_LEVELS,
  CLOUD_VOLUME_RANGE_METERS,
  type CloudOptions,
  type CloudQuality,
  type CloudSettings,
  type CloudState,
  DEFAULTS,
  MEASURED_FRAME_LONGEST_SECONDS,
  cloudVolumeStatus,
  detectCloudQuality,
  drawnThicknessMeters,
  resolveCloudState,
} from './cloudSettings.js'
import { type CloudViewNodes, SETTLE_FRAMES, VOLUME_SMALLEST_THICKNESS_KILOMETERS } from './cloudNodes.js'
import {
  CLOUD_PASS_ORDER,
  createOvercastRequest,
  fillOvercastRequest,
  joinOvercast,
  layersOf,
  leaveOvercast,
  orderSkyLayers,
  sameCloudState,
} from './cloudLayers.js'
import { CloudShading } from './cloudShading.js'
import { PLACEHOLDER_TEXTURE } from './placeholderTexture.js'
import { CloudLighting } from './cloudLighting.js'
import { CloudMarch } from './cloudMarch.js'
import { type CloudTransmittanceAlongRay, type CloudTransmittanceOptions, createTransmittanceAlongRay } from './cloudTransmittance.js'
import { CloudPass } from './cloudPass.js'
import { CloudWind } from './cloudWind.js'
import { type CloudFlash, CloudFlashes } from './cloudFlashes.js'
import { type CloudProbe, CloudProbes } from './cloudProbe.js'
import { CloudRevision } from './cloudRevision.js'
import { CloudsOnScreen } from './cloudsOnScreen.js'
import { AdaptiveCloudQuality, cloudQualityMessage, lowerCloudQuality } from './adaptiveQuality.js'
import { type CloudViewer, createCloudViewNodes, layerNearFade } from './cloudViewNodes.js'

const scratchSun = new Vector3()
const scratchMapPoint = new Vector3()

/**
 * A global cloud layer, as a plugin: install it with `earth.addPlugin(clouds)` or `<Clouds>` from `@earthkit/clouds/react`.
 * It needs no input: the coverage is fractal noise on the globe, seeded, drifting with the wind, drawn as a sheet or
 * through the layer's thickness, lit by `<Atmosphere>` (white without one). Changing the settings (`setSettings`) updates
 * uniforms only. More: docs/spike/SPIKE.md, "Clouds: the plugin".
 *
 * @example
 * import { Clouds } from '@earthkit/clouds'
 *
 * const clouds = new Clouds({ coverage: 0.6, altitudeMeters: 2000 })
 * earth.addPlugin(clouds)
 * clouds.setSettings({ ...clouds.settings, coverage: 0.8 })
 */
export class Clouds implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  protected settingsValue: CloudSettings = {}
  protected stateValue: CloudState = DEFAULTS
  /** Whether `stateValue` was applied to the uniforms: false until the first `setSettings` (the constructor's). */
  protected stateApplied = false
  protected qualityValue: CloudQuality
  /** `CloudOptions.createNoiseWorker`. */
  protected readonly createNoiseWorker: (() => Worker) | null
  /** Lowers the resolution, then the volume, if frames near the clouds run slow, when `'auto'` picked the quality. */
  protected readonly adaptive: AdaptiveCloudQuality
  /** Whether the clouds asked for the frame being drawn (wind, settling): only then is its time a real frame's. */
  protected askedForFrame = false
  /** The rendered camera's atmosphere nodes `reflectionRadiance` shares across materials, for the atmosphere they came from. */
  protected reflectionCamera: { atmosphere: Atmosphere; nodes: ReturnType<Atmosphere['context']['createCameraNodes']> } | null = null
  protected earth: Earth | null = null
  protected context: PluginContext | null = null
  protected coverageMapValue: CloudCoverageMap | null = null
  protected coverageMapFailed = false
  /** Removes the sun shadow registered once `shadows` was on (turning it off keeps it registered, off by a uniform). */
  protected removeShadow: (() => void) | null = null
  /** The render pass's registration. */
  protected removePass: (() => void) | null = null
  /** The sky layer's registration (`orderSkyLayers`). */
  protected removeSkyLayer: (() => void) | null = null
  /** The layer's uniforms and the node graphs of its cloud field (`createShading`). */
  protected readonly shading = this.createShading()
  /** The clouds' light, reflection and sun shadow, and the marches through them, over `shading` (`createLighting`, `createMarch`). */
  protected readonly lighting = this.createLighting()
  protected readonly march = this.createMarch()
  /** What the camera's uniforms read from these clouds (`createViewNodes`). */
  protected readonly viewer: CloudViewer = {
    shading: this.shading,
    state: () => this.stateValue,
    morphVisibility: () => this.morphVisibility,
    drawingSettleFrame: () => this.drawingSettleFrame,
    viewChanged: () => {
      this.settleFrames = SETTLE_FRAMES
    },
    shown: visibility => {
      this.lastVisibility = visibility
    },
  }

  /** The render pass's node graphs (`build`). */
  protected readonly pass = new CloudPass({
    shading: this.shading,
    lighting: this.lighting,
    march: this.march,
    createViewNodes: camera => this.createViewNodes(camera),
    quality: () => this.qualityValue,
    resolutionScale: () => this.resolutionScale,
    baseMeters: () => this.stateValue.altitudeMeters,
    built: atmosphere => this.onScreen.built(atmosphere),
    compiling: material => this.onScreen.compile(material),
    compiled: material => {
      if (this.onScreen.compiled(material)) this.requestSettledFrames()
    },
    showersCompiled: () => this.requestSettledFrames(),
  })

  /** 1 on the globe, 0 on the flat map. */
  protected morphVisibility = 1
  /** The clouds' visibility in the last frame drawn, 0 to 1: frames are only asked for while they show. */
  protected lastVisibility = 1
  /** The changes their sun shadow and their reflection show. */
  protected readonly revision = new CloudRevision()
  /** Whether the clouds have compiled and show yet: until then, the atmosphere's sky stands in for them. */
  protected readonly onScreen = new CloudsOnScreen()
  /** True once the volume's 3D noise is generated. */
  protected volumeNoiseReady = false
  protected volumeNoiseRequested = false
  /** Frames still to draw so that the clouds rebuilt from the frames before converge. */
  protected settleFrames = 0
  /** The camera's position in the frame being drawn, ECEF metres: the clouds over it set the atmosphere's overcast. */
  protected readonly cameraPositionMeters = new Vector3()
  protected readonly wind = new CloudWind(this.cameraPositionMeters)
  /** The atmosphere whose overcast the clouds set while installed, with the earth's other layers. */
  protected overcastAtmosphere: Atmosphere | null = null
  /** What the clouds ask of that atmosphere's overcast, filled in place each frame. */
  protected readonly overcastRequest = createOvercastRequest(this.shading)
  /** The probes that read these clouds (`createProbe`). */
  protected readonly probes = new CloudProbes({ shading: this.shading, march: this.march, requestFrame: () => this.earth?.requestFrame() })
  /** The flashes that light these clouds (`createFlash`). */
  protected readonly flashes = new CloudFlashes()
  /** Whether the frame being drawn is one of those: any other frame (tiles loading, the app's own changes) starts them. */
  protected drawingSettleFrame = false

  constructor({ name = 'clouds', quality = 'auto', highestQuality = 'ultra', createNoiseWorker = createCloudNoiseWorker, ...settings }: CloudOptions = {}) {
    if (typeof name !== 'string' || name.length === 0) throw new Error('Clouds: give it a non-empty `name`, or leave it out for "clouds".')

    if (quality !== 'auto' && !Object.hasOwn(CLOUD_QUALITY_LEVELS, quality)) {
      throw new Error(`Clouds: quality must be 'auto', 'ultra', 'high' or 'low', got ${String(quality)}.`)
    }

    if (!Object.hasOwn(CLOUD_QUALITY_LEVELS, highestQuality)) {
      throw new Error(`Clouds: highestQuality must be 'ultra', 'high' or 'low', got ${String(highestQuality)}.`)
    }

    this.name = name
    this.createNoiseWorker = createNoiseWorker
    this.qualityValue = quality === 'auto' ? lowerCloudQuality(detectCloudQuality(), highestQuality) : quality
    this.adaptive = new AdaptiveCloudQuality(this.qualityValue, quality === 'auto')
    this.shading.drawsNearLayer &&= quality === 'auto'
    this.setSettings(settings)
  }

  /** Makes `shading`: override to return a `CloudShading` subclass that changes the cloud field's node graphs. Called while constructing: a subclass's own fields are not set yet. */
  protected createShading(): CloudShading {
    return new CloudShading(() => this.qualityValue)
  }

  /** Makes `lighting`, after `shading`: override to return a `CloudLighting` subclass. Called while constructing: a subclass's own fields are not set yet. */
  protected createLighting(): CloudLighting {
    return new CloudLighting(this.shading)
  }

  /** Makes `march`, after `shading`: override to return a `CloudMarch` subclass. Called while constructing: a subclass's own fields are not set yet. */
  protected createMarch(): CloudMarch {
    return new CloudMarch(this.shading)
  }

  /** The quality level the clouds draw at: `CloudOptions.quality` with `'auto'` resolved. */
  get quality(): CloudQuality {
    return this.qualityValue
  }

  /**
   * The share of the screen's width and height the clouds are drawn at: the quality's, or lower for cirrus, which is soft,
   * and once `'auto'` found that too slow.
   */
  get resolutionScale(): number {
    return this.stateValue.cloudType === 'cirrus' ? Math.min(this.adaptive.resolutionScale, CIRRUS_RESOLUTION_SCALE) : this.adaptive.resolutionScale
  }

  /** The settings as given, as passed to the constructor or `setSettings`. */
  get settings(): Readonly<CloudSettings> {
    return this.settingsValue
  }

  /** The settings with defaults filled in. */
  get state(): CloudState {
    return this.stateValue
  }

  /**
   * Replaces the settings: those left out take their defaults. To change one, spread the current ones:
   * `clouds.setSettings({ ...clouds.settings, coverage: 0.8 })`. Throws, stating the fix, on a value out of range
   * (nothing changes then). Compiles nothing again, but for the first rain shafts, the first `shadows` and the first volume of a layer with a flash (`createFlash`).
   */
  setSettings(settings: CloudSettings): void {
    const state = resolveCloudState(settings)

    this.settingsValue = { ...settings }
    // The same state resolved again (a weather change that left the clouds as they were): nothing to apply, and no
    // frames to settle.
    if (this.stateApplied && sameCloudState(this.stateValue, state)) return

    this.stateApplied = true
    this.stateValue = state
    this.shading.applyState(state)
    this.followVolumeRange()
    this.pass.followResolutionScale()
    this.settleFrames = SETTLE_FRAMES
    if (this.context !== null) {
      this.generateVolumeNoise(this.context)
      this.followShadowSetting(this.context)
    }

    const isBuiltAgain = this.pass.followShowers(state)

    if ((this.pass.followFlashes(this.flashes, this.hasVolume) || isBuiltAgain) && this.context !== null) this.registerPass(this.context)

    if (this.earth !== null) orderSkyLayers(this.earth)

    this.earth?.requestFrame()
  }

  /** Whether the settings ask for a volume: neither cirrus, which has its own thickness, nor a flat sheet. */
  protected get hasVolume(): boolean {
    const { cloudType, thicknessMeters } = this.stateValue

    return cloudType !== 'cirrus' && thicknessMeters / 1000 >= VOLUME_SMALLEST_THICKNESS_KILOMETERS
  }

  /** How far from the camera the clouds are volumetric. */
  protected get volumeRangeMeters(): number {
    return CLOUD_VOLUME_RANGE_METERS
  }

  /**
   * Turns the volume on once its noise is ready, unless flat, cirrus or given up by `'auto'`, which keeps its look (the near layer);
   * `fade` over seconds, as `'auto'` steps.
   */
  protected followVolumeRange(fade = false): void {
    const range = this.volumeNoiseReady && this.hasVolume ? this.volumeRangeMeters / 1000 : 0

    this.shading.volumeReach.follow(this.adaptive.withoutVolume ? 0 : range, fade ? this.volumeRangeMeters / 1000 : 0, this.shading.drawsNearLayer ? range : 0)
  }

  /**
   * Registers the clouds' sun shadow the first time `shadows` is on, then turns it on or off with a uniform: registering
   * or removing it changes every lit shader and the frame's composite, which would compile again. Clouds that never cast
   * shadows register none, and cost the lit shaders nothing.
   */
  protected followShadowSetting(context: PluginContext): void {
    this.shading.shadowsOn.value = this.stateValue.shadows ? 1 : 0
    if (this.stateValue.shadows) {
      this.removeShadow ??= context.registerSunShadow({
        name: this.name,
        transmittance: inputs => this.lighting.sunTransmittance(inputs),
        topAltitudeMeters: () => this.layerMiddleMeters(),
        revision: () => this.revision.value,
      })
    }
  }

  /** The coverage map given with `setCoverageMap`, loaded or not; null for the procedural weather. */
  get coverageMap(): CloudCoverageMap | null {
    return this.coverageMapValue
  }

  /**
   * Draws real cloud cover from `map` (an image or tiles of the app's) instead of the procedural weather, or the
   * procedural weather again with null. The map loads when the clouds are installed (the earth counts as loading until
   * then) and shows once loaded; until then, and if it fails (a console warning says why), the weather stays
   * procedural. `coverage` then shifts the map's cover: 0.5 (the default) shows it as it is, lower clears, higher
   * clouds over. The clouds do not dispose the map.
   */
  setCoverageMap(map: CloudCoverageMap | null): void {
    if (map === this.coverageMapValue) return

    this.coverageMapValue = map
    this.coverageMapFailed = false
    this.shading.mapWeight.value = 0
    this.shading.coverageTexture.value = PLACEHOLDER_TEXTURE
    if (map !== null && this.context !== null) this.loadCoverageMap(map, this.context)

    this.earth?.requestFrame()
  }

  /** Draws the frames the clouds rebuilt from the frames before need to settle on a change the camera did not make. */
  protected requestSettledFrames(): void {
    this.settleFrames = SETTLE_FRAMES
    this.earth?.requestFrame()
  }

  /**
   * Sets the atmosphere's overcast from the clouds over the camera: under them its haze and skylight dim (its sky only
   * where the clouds do not show), and above their top they clear. The cover is the coverage map's over the camera once
   * loaded, else `coverage` (the procedural weather's average cover), or a band's there. Passing null, or another atmosphere, puts the last
   * one back as it was before.
   */
  protected followOvercast(atmosphere: Atmosphere | null): void {
    if (this.overcastAtmosphere !== atmosphere) {
      if (this.overcastAtmosphere !== null) leaveOvercast(this.overcastAtmosphere, this)

      this.overcastAtmosphere = atmosphere
    }

    if (atmosphere === null) return

    const request = this.overcastRequest

    fillOvercastRequest(request, this.stateValue, this.coverAboveCamera(), this.cameraPositionMeters)
    request.sunOcclusion *= this.morphVisibility
    request.drawnShare = this.onScreen.hasShown() ? layerNearFade(this.shading, this.stateValue, request.cameraHeightMeters) : 0
    // Set before this frame's render, but a change (a jump, the map loading) asks for one more to settle on it.
    if (joinOvercast(atmosphere, this, request)) this.earth?.requestFrame()
  }

  /** Registers the render pass, in place of the one before, with rain shafts once it has rained. */
  protected registerPass(context: PluginContext): void {
    // A pass registered again leaves the screen until its own build shows.
    this.removePass?.()
    this.onScreen.reset()
    this.pass.registered()
    this.removePass = context.registerRenderPass({ name: this.name, stage: 'radiance', order: CLOUD_PASS_ORDER, build: inputs => this.pass.build(inputs) })
  }

  /** Whether the clouds are installed on an earth. */
  get isInstalled(): boolean {
    return this.context !== null
  }

  /** The middle of the layer's height, metres above the ellipsoid. */
  layerMiddleMeters(): number {
    return this.stateValue.altitudeMeters + drawnThicknessMeters(this.stateValue) / 2
  }

  /** Whether the sky layer (reflections) is registered. */
  get hasSkyLayer(): boolean {
    return this.removeSkyLayer !== null
  }

  /** Registers the sky layer (reflections), or takes it out, for `orderSkyLayers`. */
  setSkyLayerRegistered(registered: boolean): void {
    if (!registered) {
      this.removeSkyLayer?.()
      this.removeSkyLayer = null
    } else if (this.removeSkyLayer === null && this.context !== null) {
      this.removeSkyLayer = this.context.registerSkyLayer({
        name: this.name,
        radiance: inputs => this.reflectionRadiance(inputs),
        altitudeMeters: () => this.layerMiddleMeters(),
        revision: () => this.revision.value,
      })
    }
  }

  /** The share of the sky the clouds cover over the camera, 0 to 1. */
  protected coverAboveCamera(): number {
    const { coverage } = this.stateValue
    const map = this.coverageMapValue
    const position = this.cameraPositionMeters

    if (position.lengthSq() === 0) return coverage

    const isMapped = map !== null && this.shading.mapWeight.value >= 0.5

    return this.shading.bands.coverAt(position, isMapped ? mappedCoverage(map, this.wind.mapPoint(position, scratchMapPoint), coverage) : coverage)
  }

  /** Takes in the clouds the app places, here its bands; whether they changed. @hot */
  protected followCover(): boolean {
    const { bands, coverage } = this.shading
    const changed = bands.update()

    coverage.value = bands.drawnCoverage(this.stateValue.coverage)
    this.revision.followPlaced(bands.changes)

    return changed
  }

  /** Loads `map` and shows it, unless another map (or none) was set meanwhile. */
  protected loadCoverageMap(map: CloudCoverageMap, context: PluginContext): void {
    const loading = map.load().then(
      texture => {
        if (this.coverageMapValue !== map) return

        this.shading.coverageTexture.value = texture
        this.shading.mapWeight.value = 1
        // The map drifts with the wind from now on, not by however far the wind has turned since the install.
        this.wind.startMap(this.shading)
        this.requestSettledFrames()
      },
      (error: unknown) => {
        if (this.coverageMapValue !== map) return

        this.coverageMapFailed = true
        console.warn(`Clouds: the coverage map did not load, so the weather stays procedural. ${error instanceof Error ? error.message : String(error)}`)
      },
    )

    context.trackLoading(loading)
  }

  install(context: PluginContext): void {
    const { earth } = context

    this.earth = earth
    this.context = context
    if (this.coverageMapValue !== null && this.shading.mapWeight.value === 0 && !this.coverageMapFailed) this.loadCoverageMap(this.coverageMapValue, context)

    // Throws on a name already taken (a second layer without its own `name`): before joining the earth's layers.
    this.registerPass(context)
    this.shading.installed.value = 1
    layersOf(earth).add(this)
    this.volumeNoiseRequested = false
    this.generateVolumeNoise(context)
    orderSkyLayers(earth)
    this.followShadowSetting(context)
    context.onUpdate(frame => this.update(earth, context, frame))
    context.onDispose(() => {
      this.followOvercast(null)
      this.onScreen.reset()
      this.probes.release()
      layersOf(earth).delete(this)
      // The context removes this layer's own registrations; the others' sky layers keep their order.
      this.removePass = null
      this.pass.unregistered()
      this.removeSkyLayer = null
      this.reflectionCamera = null
      this.askedForFrame = false
      this.wind.reset()
      if (this.earth === earth) this.earth = null

      if (this.context === context) {
        this.context = null
        this.shading.installed.value = 0
        // The context removes the shadow itself.
        this.removeShadow = null
      }
    })
  }

  /** Starts the volume's noise, for the first settings with a volume: until it is ready (a second or so), the clouds draw as they do far away. */
  protected generateVolumeNoise(context: PluginContext): void {
    if (!this.volumeNoiseReady && !this.volumeNoiseRequested && this.hasVolume) {
      this.volumeNoiseRequested = true
      context.trackLoading(
        loadCloudNoise(this.createNoiseWorker, () => {
          this.volumeNoiseReady = true
          this.followVolumeRange()
          this.requestSettledFrames()
        }),
      )
    }
  }

  /** One frame: the wind's drift, the fade to the flat map, the sun, the overcast and the quality; true while it animates. @hot */
  protected update(earth: Earth, context: PluginContext, { deltaSeconds, morph, camera, renderer }: PluginFrame): boolean {
    const { windMetersPerSecond } = this.stateValue

    camera.updateMatrixWorld()
    this.cameraPositionMeters.setFromMatrixPosition(camera.matrixWorld)
    this.wind.advance(this.shading, this.stateValue, earth, deltaSeconds)

    if (this.followCover()) this.settleFrames = SETTLE_FRAMES

    this.morphVisibility = 1 - morph
    this.shading.shadowVisibility.value = this.morphVisibility
    this.revision.follow(this.shading, this.stateValue, this.wind.travelledMeters)
    const atmosphere = earth.atmosphere

    if (atmosphere !== null) this.followSun(atmosphere)

    this.followOvercast(this.stateValue.overcast ? atmosphere : null)
    this.probes.update(renderer, atmosphere, this.revision.value, this.morphVisibility)
    this.settleFrames = Math.max(this.settleFrames, Math.max(this.flashes.update(), this.shading.volumeReach.advance(deltaSeconds)) * SETTLE_FRAMES)

    const showing = this.morphVisibility > 0 && this.lastVisibility > 0 && this.shading.coverage.value > 0

    // Not before the first view has loaded: parsing and composing its tiles slows frames the clouds do not cost. (Tiles
    // loading later, as the camera moves, are counted: they may never stop while it does.)
    if (this.adaptive.deciding && showing && this.askedForFrame && earth.loaded && !this.onScreen.compiling) this.measureFrame(deltaSeconds)

    const settling = this.settleFrames > 0

    this.drawingSettleFrame = settling
    if (this.settleFrames > 0) this.settleFrames--

    this.askedForFrame = showing && (windMetersPerSecond !== 0 || settling || this.comparing)

    return this.askedForFrame
  }

  /** Points the clouds' light at the atmosphere's sun; a turn of it settles the frames rebuilt from the ones before. @hot */
  protected followSun(atmosphere: Atmosphere): void {
    scratchSun.copy(atmosphere.sunDirectionECEF).normalize()
    if (!scratchSun.equals(this.shading.sunDirection.value)) this.settleFrames = SETTLE_FRAMES

    this.shading.sunDirection.value.copy(scratchSun)
  }

  /** Whether `'auto'` still needs frames without the volume to compare: on a still screen too, or it would stay off. */
  protected get comparing(): boolean {
    return this.adaptive.comparingFrames > 0 && this.hasVolume && this.withinVolumeReach
  }

  /** Whether the camera is low enough for the volume to draw. */
  protected get withinVolumeReach(): boolean {
    const { altitudeMeters, thicknessMeters } = this.stateValue

    return getHeightAboveEllipsoidMeters(this.cameraPositionMeters) - altitudeMeters - thicknessMeters <= this.volumeRangeMeters
  }

  /**
   * With `quality: 'auto'`, measures frames drawn with the volume within reach (the camera within
   * `volumeRangeMeters` of the layer's top) and steps down while they are too slow (`AdaptiveCloudQuality`). Only
   * frames the clouds asked for count, with no pause longer than `MEASURED_FRAME_LONGEST_SECONDS`, and none before the
   * first view has loaded. A display capping frames at 30 per second counts as slow, but keeps the volume (a phone, after a round without it).
   */
  protected measureFrame(deltaSeconds: number): void {
    // Nor while the volume's reach fades: those frames still pay for most of it.
    if (this.shading.volumeReach.fading || (this.shading.volumeReach.targetKilometers === 0 && !(this.adaptive.withoutVolume && this.hasVolume))) return

    if (!this.withinVolumeReach) return

    if (this.adaptive.comparingFrames > 0) this.adaptive.comparingFrames--

    if (!(deltaSeconds > 0 && deltaSeconds < MEASURED_FRAME_LONGEST_SECONDS)) return

    const step = this.adaptive.measure(deltaSeconds)

    if (step === null) return

    console.info(cloudQualityMessage(step, this.qualityValue))
    this.followVolumeRange(true)
    this.pass.followResolutionScale()
    this.requestSettledFrames()
  }

  /**
   * The settings, the quality, the coverage map's state, and the volume's: `'flat'` for cirrus or a layer too thin for one,
   * `'off'` while `'auto'` draws without it, `'generating'` while its noise is generated, `'on'`.
   */
  inspect(): CloudState & { quality: CloudQuality; coverageMap: 'none' | 'loading' | 'loaded' | 'failed'; volume: 'off' | 'generating' | 'flat' | 'on' } {
    const coverageMap = this.coverageMapValue === null ? 'none' : this.shading.mapWeight.value > 0 ? 'loaded' : this.coverageMapFailed ? 'failed' : 'loading'

    return {
      ...this.stateValue,
      quality: this.qualityValue,
      coverageMap,
      volume: cloudVolumeStatus(this.hasVolume, this.adaptive.withoutVolume, this.volumeNoiseReady),
    }
  }

  /** The uniforms that follow the camera a pipeline renders with, made per build (`createCloudViewNodes`). */
  protected createViewNodes(camera: Camera): CloudViewNodes {
    return createCloudViewNodes(camera, this.viewer)
  }

  /**
   * How much of an effect's light the clouds in front of it let through, for effects drawn after the clouds, in a
   * render pass of the app's own: call the returned function in the effect's shader and multiply its light by it
   * (premultiplied: colour and opacity). It reads the volumetric clouds, up to 50 km from the camera (400 km for `StormClouds`); without their volume it is 1. Each call
   * reads them `steps` times: call it once per pixel, or per vertex with the ray's direction. With several layers, multiply theirs.
   *
   * @example
   * import { Clouds } from '@earthkit/clouds'
   * import type { Camera } from 'three'
   * import { color, positionView } from 'three/tsl'
   * import { AdditiveBlending, MeshBasicNodeMaterial } from 'three/webgpu'
   *
   * declare const clouds: Clouds
   * declare const camera: Camera
   *
   * const through = clouds.createTransmittanceAlongRay(camera)
   * const glow = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending })
   *
   * glow.colorNode = color(0xff8040).mul(through(positionView.length()))
   */
  createTransmittanceAlongRay(camera: Camera, options: CloudTransmittanceOptions = {}): CloudTransmittanceAlongRay {
    return createTransmittanceAlongRay({ march: this.march, shading: this.shading, view: this.createViewNodes(camera) }, camera, options)
  }

  /**
   * A probe that reads these clouds at a point you move: how thick the cloud is there, how much sun reaches it and the
   * light around it, on the CPU, a frame or two late. It reads the volume wherever it is drawn (none for cirrus, a flat
   * sheet, or where `'auto'` gave it up: clear air). Dispose it when done. With several layers, make one on each: add
   * their extinctions, multiply their sun's shares and keep the brighter radiance.
   *
   * @example
   * import { Clouds } from '@earthkit/clouds'
   *
   * declare const clouds: Clouds
   *
   * const probe = clouds.createProbe()
   *
   * probe.position.set(6_380_137, 0, 0)
   */
  createProbe(): CloudProbe {
    return this.probes.create()
  }

  /**
   * A light inside the volumetric clouds that you place and brighten each frame, as `@earthkit/weather`'s `Lightning` does:
   * the cloud around it glows. A dark one costs nothing. The first of a layer builds the clouds' shader again, so
   * make it before they show (they leave the screen while it compiles). A layer without volume shows none.
   *
   * @example
   * import { Clouds } from '@earthkit/clouds'
   *
   * const clouds = new Clouds()
   * const flash = clouds.createFlash()
   */
  createFlash(): CloudFlash {
    const flash = this.flashes.create()

    if (this.pass.followFlashes(this.flashes, this.hasVolume) && this.context !== null) this.registerPass(this.context)

    return flash
  }

  /**
   * A strip of the globe where this layer has a cover of its own, to place and move through its fields, as a front's clouds:
   * dispose it when done. The first 4 are drawn, a later one over an earlier. A `StormClouds` layer has none.
   *
   * @example
   * import { Clouds } from '@earthkit/clouds'
   *
   * const clouds = new Clouds({ coverage: 0.2 })
   * const band = clouds.createBand()
   */
  createBand(): CloudBand {
    return this.shading.bands.create()
  }

  /**
   * The clouds along a ray from any point, as the sky layer that materials reflecting the sky read
   * (`earth.skyLayers.radiance`, a sea's reflection): their light premultiplied by their coverage (rgb) and the share of
   * the sky behind them they let through (a), to compose as `sky * a + rgb`. The flat layer's shading at one point of
   * the mid-height shell, hazed by the air in between, as opaque as the volume's clouds are along the ray; call it from a material drawn with the scene's camera, near which
   * the point lies. Rays into the ground see none; detail is kept to about 1/250 of the distance.
   */
  reflectionRadiance(inputs: SkyLayerInputs): Node<'vec4'> {
    const atmosphere = this.earth?.atmosphere ?? null

    // The air is measured from the point, with the rendered camera's turn into the atmosphere's frame (within a fraction
    // of a degree for a point in its view).
    // One set for every material that reflects the clouds, per atmosphere: each set updates on every render.
    if (atmosphere !== null && this.reflectionCamera?.atmosphere !== atmosphere) {
      this.reflectionCamera = { atmosphere, nodes: atmosphere.context.createCameraNodes() }
    }

    return this.lighting.reflectionRadiance(inputs, atmosphere, atmosphere === null ? null : this.reflectionCamera!.nodes)
  }
}
