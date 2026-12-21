import { getHeightAboveEllipsoidMeters } from '@earthkit/globe/nodes'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type PluginFrame, type SkyLayerInputs } from '@earthkit/globe/plugin'
import { type Atmosphere, type Earth } from '@earthkit/globe'
import { MathUtils, Vector3, type Camera } from 'three'
import type { Node } from 'three/webgpu'

import type { CloudCoverageMap } from './CloudCoverageMap.js'
import { createCloudNoiseWorker, generateCloudNoise } from './noise.js'
import { WGS84_EQUATORIAL_RADIUS_METERS } from './shell.js'
import {
  CLOUD_FRAME_SAMPLES,
  CLOUD_QUALITY_LEVELS,
  CLOUD_TYPE_HEAPING,
  CLOUD_VOLUME_RANGE_METERS,
  type CloudOptions,
  type CloudQuality,
  type CloudSettings,
  type CloudState,
  DEFAULTS,
  MEASURED_FRAME_LONGEST_SECONDS,
  cloudDriftMeters,
  cloudSunOcclusion,
  detectCloudQuality,
  framesTooSlow,
  resolveCloudState,
  typeDensityScale,
} from './cloudSettings.js'
import {
  type CloudViewNodes,
  EVOLUTION_PERIOD,
  EVOLUTION_RATE,
  OVERCAST_FADE_END_METERS,
  OVERCAST_FADE_START_METERS,
  SETTLE_FRAMES,
  VOLUME_SMALLEST_THICKNESS_KILOMETERS,
  heapedTopShare,
} from './cloudNodes.js'
import {
  CLOUD_PASS_ORDER,
  type CloudOvercastRequest,
  joinOvercast,
  passOrderFor,
  layersOf,
  leaveOvercast,
  orderSkyLayers,
  sameCloudState,
} from './cloudLayers.js'
import { CloudShading, PLACEHOLDER_TEXTURE } from './cloudShading.js'
import { CloudLighting } from './cloudLighting.js'
import { CloudMarch } from './cloudMarch.js'
import { CloudPass } from './cloudPass.js'
import { cloudVolumeStatus } from './cloudSettings.js'
import { CloudsOnScreen } from './cloudsOnScreen.js'
import { type CloudViewer, createCloudViewNodes, layerNearFade } from './cloudViewNodes.js'

const scratchSun = new Vector3()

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
  /** Whether `'auto'` picked ultra, which drops to high if frames near the clouds run slow. */
  protected adaptiveQuality: boolean
  /** Frame times measured near the clouds, seconds, while `adaptiveQuality` decides. */
  protected frameSamples: number[] = []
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
  /** The render pass's registration and its order among the earth's cloud layers (`followLayerOrder`). */
  protected removePass: (() => void) | null = null
  protected passOrder = CLOUD_PASS_ORDER
  /** The sky layer's registration (`orderSkyLayers`). */
  protected removeSkyLayer: (() => void) | null = null
  /** The wind's angle when the map loaded: the map drifts by the angle since. */
  protected mapLoadAngleRadians = 0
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
  protected windAngleRadians = 0
  /** The earth's date at the last update, milliseconds since 1970 (NaN before the first): `windFollowsDate` drifts by its change. */
  protected lastDateMilliseconds = Number.NaN
  /** How far the wind carried the clouds by frame time since the date last changed, metres (`cloudDriftMeters`). */
  protected freeDriftMeters = 0
  /** Whether the clouds have compiled and show yet: until then, the atmosphere's sky stands in for them. */
  protected readonly onScreen = new CloudsOnScreen()
  /** At the `'ultra'` quality: true once the 3D noise is generated. */
  protected volumeNoiseReady = false
  /** Frames still to draw so that the clouds rebuilt from the frames before converge (at a resolution scale under 1). */
  protected settleFrames = 0
  /** The camera's position in the frame being drawn, ECEF metres: the clouds over it set the atmosphere's overcast. */
  protected readonly cameraPositionMeters = new Vector3()
  /** The atmosphere whose overcast the clouds set while installed, with the earth's other layers. */
  protected overcastAtmosphere: Atmosphere | null = null
  /** What the clouds ask of that atmosphere's overcast, filled in place each frame. */
  protected readonly overcastRequest: CloudOvercastRequest = { sunOcclusion: 0, topMeters: 0, cameraHeightMeters: 0, drawnShare: 0 }
  /** Whether the frame being drawn is one of those: any other frame (tiles loading, the app's own changes) starts them. */
  protected drawingSettleFrame = false

  constructor({ name = 'clouds', quality = 'auto', createNoiseWorker = createCloudNoiseWorker, ...settings }: CloudOptions = {}) {
    if (typeof name !== 'string' || name.length === 0) throw new Error('Clouds: give it a non-empty `name`, or leave it out for "clouds".')

    if (quality !== 'auto' && !Object.hasOwn(CLOUD_QUALITY_LEVELS, quality)) {
      throw new Error(`Clouds: quality must be 'auto', 'ultra', 'high' or 'low', got ${String(quality)}.`)
    }

    this.name = name
    this.createNoiseWorker = createNoiseWorker
    this.qualityValue = quality === 'auto' ? detectCloudQuality() : quality
    this.adaptiveQuality = quality === 'auto' && this.qualityValue === 'ultra'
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
   * (nothing changes then). Updates uniforms only.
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
    this.settleFrames = SETTLE_FRAMES
    if (this.context !== null) this.followShadowSetting(this.context)

    if (this.pass.followShowers(state) && this.context !== null) this.registerPass(this.context)

    if (this.earth !== null) orderSkyLayers(this.earth)

    this.earth?.requestFrame()
  }

  /** Turns the volume on once its noise is ready, at the `'ultra'` quality, unless the layer is a flat sheet or cirrus. */
  protected followVolumeRange(): void {
    const volumetric =
      CLOUD_QUALITY_LEVELS[this.qualityValue].volumetricSteps > 0 &&
      this.volumeNoiseReady &&
      this.stateValue.cloudType !== 'cirrus' &&
      this.stateValue.thicknessMeters / 1000 >= VOLUME_SMALLEST_THICKNESS_KILOMETERS

    this.shading.volumeRangeKilometers.value = volumetric ? CLOUD_VOLUME_RANGE_METERS / 1000 : 0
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
   * loaded, else `coverage` (the procedural weather's average cover). Passing null, or another atmosphere, puts the last
   * one back as it was before.
   */
  protected followOvercast(atmosphere: Atmosphere | null): void {
    if (this.overcastAtmosphere !== atmosphere) {
      if (this.overcastAtmosphere !== null) leaveOvercast(this.overcastAtmosphere, this)

      this.overcastAtmosphere = atmosphere
    }

    if (atmosphere === null) return

    const { coverage, densityScale, altitudeMeters, thicknessMeters, cloudType } = this.stateValue
    // A set type's clouds stop at its top; varied ones may reach the layer's.
    const topMeters = altitudeMeters + thicknessMeters * (cloudType === 'varied' ? 1 : heapedTopShare(CLOUD_TYPE_HEAPING[cloudType]))
    // The cover over the camera says little of the ground seen from space: it fades out on the way there.
    const position = this.cameraPositionMeters
    const metersAboveTop = position.lengthSq() === 0 ? 0 : getHeightAboveEllipsoidMeters(position) - topMeters
    const nearness = 1 - MathUtils.smoothstep(metersAboveTop, OVERCAST_FADE_START_METERS, OVERCAST_FADE_END_METERS)
    const request = this.overcastRequest

    request.sunOcclusion = cloudSunOcclusion(this.coverAboveCamera(coverage), typeDensityScale(densityScale, cloudType)) * this.morphVisibility * nearness
    request.topMeters = topMeters
    request.cameraHeightMeters = metersAboveTop + topMeters
    request.drawnShare = this.onScreen.hasShown() ? layerNearFade(this.shading, this.stateValue, request.cameraHeightMeters) : 0
    // Set before this frame's render, but a change (a jump, the map loading) asks for one more to settle on it.
    if (joinOvercast(atmosphere, this, request)) this.earth?.requestFrame()
  }

  /** Registers the render pass at `passOrder`, in place of the one before, with rain shafts once it has rained. */
  protected registerPass(context: PluginContext): void {
    // A pass registered again leaves the screen until its own build shows.
    this.removePass?.()
    this.onScreen.reset()
    this.removePass = context.registerRenderPass({ name: this.name, stage: 'radiance', order: this.passOrder, build: inputs => this.pass.build(inputs) })
  }

  /**
   * With several cloud layers on the earth (each a `Clouds` with its own `name` and altitude), draws the farthest from the
   * camera's height first, so that the nearer ones cover it: from below, the high layer behind the low one; from above,
   * the other way. The order changes only when the camera passes the middle between two layers, and then rebuilds the
   * render pipeline once. With one layer, it never changes.
   */
  protected followLayerOrder(context: PluginContext): void {
    const earth = this.earth

    if (earth === null || this.removePass === null) return

    const order = passOrderFor(earth, this, getHeightAboveEllipsoidMeters(this.cameraPositionMeters))

    // Near the middle between two layers the order holds, so a camera hovering there does not rebuild the pipeline each frame.
    if (order === null || order === this.passOrder) return

    this.passOrder = order
    this.registerPass(context)
  }

  /** Whether the clouds are installed on an earth. */
  get isInstalled(): boolean {
    return this.context !== null
  }

  /** The middle of the layer's height, metres above the ellipsoid. */
  layerMiddleMeters(): number {
    return this.stateValue.altitudeMeters + this.stateValue.thicknessMeters / 2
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
      })
    }
  }

  /** The share of the sky the clouds cover over the camera, 0 to 1. */
  protected coverAboveCamera(coverage: number): number {
    const map = this.coverageMapValue
    const position = this.cameraPositionMeters

    if (map === null || this.shading.mapWeight.value < 0.5 || position.lengthSq() === 0) return coverage

    // As the shader reads the map: drifted by the wind since it loaded, at the geocentric latitude.
    const longitudeDegrees = ((Math.atan2(position.y, position.x) - (this.windAngleRadians - this.mapLoadAngleRadians)) * 180) / Math.PI
    const latitudeDegrees = (Math.asin(position.z / position.length()) * 180) / Math.PI
    const mapped = map.coverageAt(latitudeDegrees, longitudeDegrees)

    return mapped === null ? coverage : Math.min(Math.max(mapped + (coverage - 0.5) * 2, 0), 1)
  }

  /** Sets the coverage map's drift uniforms: the wind's angle since the map loaded. Call it when either angle changes. */
  protected updateMapWind(): void {
    this.shading.mapWindCosine.value = Math.cos(this.windAngleRadians - this.mapLoadAngleRadians)
    this.shading.mapWindSine.value = Math.sin(this.windAngleRadians - this.mapLoadAngleRadians)
  }

  /** Loads `map` and shows it, unless another map (or none) was set meanwhile. */
  protected loadCoverageMap(map: CloudCoverageMap, context: PluginContext): void {
    const loading = map.load().then(
      texture => {
        if (this.coverageMapValue !== map) return

        this.shading.coverageTexture.value = texture
        this.shading.mapWeight.value = 1
        // The map drifts with the wind from now on, not by however far the wind has turned since the install.
        this.mapLoadAngleRadians = this.windAngleRadians
        this.updateMapWind()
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

    this.passOrder = CLOUD_PASS_ORDER
    // Throws on a name already taken (a second layer without its own `name`): before joining the earth's layers.
    this.registerPass(context)
    layersOf(earth).add(this)
    this.generateVolumeNoise(context)
    orderSkyLayers(earth)
    this.followShadowSetting(context)
    context.onUpdate(frame => this.update(earth, context, frame))
    context.onDispose(() => {
      this.followOvercast(null)
      this.onScreen.reset()
      layersOf(earth).delete(this)
      // The context removes this layer's own registrations; the others' sky layers keep their order.
      this.removePass = null
      this.removeSkyLayer = null
      this.reflectionCamera = null
      this.askedForFrame = false
      this.lastDateMilliseconds = Number.NaN
      this.freeDriftMeters = 0
      if (this.earth === earth) this.earth = null

      if (this.context === context) {
        this.context = null
        // The context removes the shadow itself.
        this.removeShadow = null
      }
    })
  }

  /** Starts the volume's noise at the `'ultra'` quality: until it is ready (under a second), the clouds draw as at high. */
  protected generateVolumeNoise(context: PluginContext): void {
    if (CLOUD_QUALITY_LEVELS[this.qualityValue].volumetricSteps > 0 && !this.volumeNoiseReady) {
      // Until the noise is ready (under a second), the clouds are drawn as at the high quality.
      context.trackLoading(
        generateCloudNoise(undefined, this.createNoiseWorker).then(
          () => {
            this.volumeNoiseReady = true
            this.followVolumeRange()
            this.requestSettledFrames()
          },
          (error: unknown) => {
            console.warn(
              `Clouds: the volumetric noise could not be generated, so the clouds draw as at the high quality; reinstall them to try again. ${error instanceof Error ? error.message : String(error)}`,
            )
          },
        ),
      )
    }
  }

  /** One frame: the wind's drift, the fade to the flat map, the sun, the overcast and the quality; true while it animates. @hot */
  protected update(earth: Earth, context: PluginContext, { deltaSeconds, morph, camera }: PluginFrame): boolean {
    const { windMetersPerSecond } = this.stateValue

    this.followWind(earth, deltaSeconds)
    this.morphVisibility = 1 - morph
    this.shading.shadowVisibility.value = this.morphVisibility
    const atmosphere = earth.atmosphere

    if (atmosphere !== null) this.followSun(atmosphere)

    camera.updateMatrixWorld()
    this.cameraPositionMeters.setFromMatrixPosition(camera.matrixWorld)
    this.followOvercast(this.stateValue.overcast ? atmosphere : null)
    this.followLayerOrder(context)
    const showing = this.morphVisibility > 0 && this.lastVisibility > 0 && this.stateValue.coverage > 0

    // Not before the first view has loaded: parsing and composing its tiles slows frames the clouds do not cost. (Tiles
    // loading later, as the camera moves, are counted: they may never stop while it does.)
    if (this.adaptiveQuality && showing && this.askedForFrame && earth.loaded && !this.onScreen.compiling) this.measureFrame(deltaSeconds)

    const settling = this.settleFrames > 0 && CLOUD_QUALITY_LEVELS[this.qualityValue].resolutionScale < 1

    this.drawingSettleFrame = settling
    if (this.settleFrames > 0) this.settleFrames--

    this.askedForFrame = showing && (windMetersPerSecond !== 0 || settling)

    return this.askedForFrame
  }

  /** Moves the clouds by the wind over the frame, or with the earth's date, and reshapes them as they drift. @hot */
  protected followWind(earth: Earth, deltaSeconds: number): void {
    const { windMetersPerSecond, windFollowsDate, cloudSizeMeters } = this.stateValue
    const dateMilliseconds = earth.date.getTime()
    const dateChanged =
      windFollowsDate && Number.isFinite(this.lastDateMilliseconds) && Number.isFinite(dateMilliseconds) && dateMilliseconds !== this.lastDateMilliseconds
    const dateChangeSeconds = dateChanged ? (dateMilliseconds - this.lastDateMilliseconds) / 1000 : null
    const advanceMeters = cloudDriftMeters(windMetersPerSecond, deltaSeconds, dateChangeSeconds, this.freeDriftMeters)

    this.freeDriftMeters = windFollowsDate && !dateChanged ? this.freeDriftMeters + advanceMeters : 0
    this.lastDateMilliseconds = dateMilliseconds
    // Nothing to move while the wind is still or the frame has no usable time: the uniforms already hold the angle.
    if (advanceMeters !== 0) {
      this.windAngleRadians = (this.windAngleRadians + advanceMeters / WGS84_EQUATORIAL_RADIUS_METERS) % (2 * Math.PI)
      this.shading.windCosine.value = Math.cos(this.windAngleRadians)
      this.shading.windSine.value = Math.sin(this.windAngleRadians)
      this.updateMapWind()
      // Signed by the time (the drift against the wind's direction), so the clouds unform as the date goes back. Kept within [0, EVOLUTION_PERIOD).
      const evolution = (this.shading.evolution.value + (advanceMeters * Math.sign(windMetersPerSecond) * EVOLUTION_RATE) / cloudSizeMeters) % EVOLUTION_PERIOD

      this.shading.evolution.value = evolution < 0 ? evolution + EVOLUTION_PERIOD : evolution
    }
  }

  /** Points the clouds' light at the atmosphere's sun; a turn of it settles the frames rebuilt from the ones before. @hot */
  protected followSun(atmosphere: Atmosphere): void {
    scratchSun.copy(atmosphere.sunDirectionECEF).normalize()
    if (!scratchSun.equals(this.shading.sunDirection.value)) this.settleFrames = SETTLE_FRAMES

    this.shading.sunDirection.value.copy(scratchSun)
  }

  /**
   * With `quality: 'auto'` at ultra, measures frames drawn with the volume within reach (the camera within
   * `CLOUD_VOLUME_RANGE_METERS` of the layer's top); after `CLOUD_FRAME_SAMPLES` of them, drops to high for good if they
   * were too slow (`framesTooSlow`), or stops measuring. Only frames the clouds asked for count, with no pause longer
   * than `MEASURED_FRAME_LONGEST_SECONDS`, and none before the first view has loaded. A display capping frames at 30 per
   * second counts as slow: ultra could not hold 60 there either way.
   */
  protected measureFrame(deltaSeconds: number): void {
    if (this.qualityValue !== 'ultra' || this.shading.volumeRangeKilometers.value === 0) return

    const { altitudeMeters, thicknessMeters } = this.stateValue

    if (getHeightAboveEllipsoidMeters(this.cameraPositionMeters) - altitudeMeters - thicknessMeters > CLOUD_VOLUME_RANGE_METERS) return

    if (!(deltaSeconds > 0 && deltaSeconds < MEASURED_FRAME_LONGEST_SECONDS)) return

    this.frameSamples.push(deltaSeconds)
    if (this.frameSamples.length < CLOUD_FRAME_SAMPLES) return

    const slow = framesTooSlow(this.frameSamples)
    const medianMilliseconds = [...this.frameSamples].sort((first, second) => first - second)[this.frameSamples.length >> 1]! * 1000

    this.frameSamples = []
    // Either way, decided: a fast GPU keeps ultra without measuring again.
    this.adaptiveQuality = false
    if (!slow) return

    console.info(
      `Clouds: frames near the volumetric clouds took ${medianMilliseconds.toFixed(1)} ms, so 'auto' now draws them as at 'high'; pass quality="ultra" to keep them volumetric, or quality="high" to skip this.`,
    )
    // The ultra shader with the volume off draws as high does; the pass builds high once it is built again (registered
    // again, or something before it changed).
    this.qualityValue = 'high'
    this.followVolumeRange()
    this.requestSettledFrames()
  }

  /**
   * The settings, the quality, the coverage map's state, and the volume's: `'off'` below the ultra quality, `'generating'`
   * while its noise is generated, `'flat'` for a layer too thin for one, `'on'`.
   */
  inspect(): CloudState & { quality: CloudQuality; coverageMap: 'none' | 'loading' | 'loaded' | 'failed'; volume: 'off' | 'generating' | 'flat' | 'on' } {
    const coverageMap = this.coverageMapValue === null ? 'none' : this.shading.mapWeight.value > 0 ? 'loaded' : this.coverageMapFailed ? 'failed' : 'loading'
    const volume = cloudVolumeStatus(this.qualityValue, this.volumeNoiseReady, this.shading.volumeRangeKilometers.value)

    return { ...this.stateValue, quality: this.qualityValue, coverageMap, volume }
  }

  /** The uniforms that follow the camera a pipeline renders with, made per build (`createCloudViewNodes`). */
  protected createViewNodes(camera: Camera): CloudViewNodes {
    return createCloudViewNodes(camera, this.viewer)
  }

  /**
   * The clouds along a ray from any point, as the sky layer that materials reflecting the sky read
   * (`earth.skyLayers.radiance`, a sea's reflection): their light premultiplied by their coverage (rgb) and the share of
   * the sky behind them they let through (a), to compose as `sky * a + rgb`. The flat layer's shading at one point of
   * the mid-height shell, hazed by the air in between; call it from a material drawn with the scene's camera, near which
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

    const cameraNodes = atmosphere === null ? null : this.reflectionCamera!.nodes

    return this.lighting.reflectionRadiance(inputs, atmosphere, cameraNodes)
  }
}
