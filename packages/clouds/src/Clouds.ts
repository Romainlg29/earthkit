import { PLUGIN_API_VERSION, type Atmosphere, type Earth, type EarthPlugin, type PluginContext, type RenderPassInputs, type SunShadowInputs } from '@earthkit/globe'
import { DataTexture, LinearFilter, Matrix4, Vector3, type Camera, type PerspectiveCamera } from 'three'
import {
  abs,
  asin,
  atan,
  Break,
  ceil,
  clamp,
  dot,
  exp,
  float,
  Fn,
  getViewPosition,
  If,
  isBackgroundDepth,
  logarithmicDepthToViewZ,
  Loop,
  max,
  min,
  mix,
  mx_noise_float,
  perspectiveDepthToViewZ,
  pow,
  saturate,
  screenSize,
  screenUV,
  select,
  smoothstep,
  sqrt,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import type { Node, NodeBuilder, UniformNode } from 'three/webgpu'

import type { CloudCoverageMap } from './CloudCoverageMap.js'
import { CLOUD_ASYMMETRY, cloudNearFade, COVERAGE_NOISE_SPREAD, WGS84_EQUATORIAL_RADIUS_METERS, WGS84_POLAR_RADIUS_METERS } from './shell.js'

export interface CloudSettings {
  /** The clouds' height above the ellipsoid, metres: 1000 to 2000 for low cumulus, 6000 and more for high cloud. Default: 3000. */
  altitudeMeters?: number
  /**
   * How far the densest clouds rise above their base at `altitudeMeters`, metres, 0 to 10 000: seen at a slant (towards the
   * horizon, from a plane), thick clouds stand up from the layer and hide one another. 0 draws a flat sheet. Only at the
   * `'high'` quality; `'low'` draws a sheet at mid-height. Default: 1500.
   */
  thicknessMeters?: number
  /** The share of the sky under cloud, 0 (clear) to 1 (overcast). Default: 0.5. */
  coverage?: number
  /** Scales the clouds' optical depth: under 1 thinner, paler clouds, over 1 thicker, greyer bases. Default: 1. */
  densityScale?: number
  /**
   * The wind carrying the clouds eastward, m/s (negative westward), and slowly reshaping them. Non-zero keeps frames
   * coming while the clouds show, on hosts that render on demand. Default: 0.
   */
  windMetersPerSecond?: number
  /**
   * The size of weather systems, metres: the coarsest scale of the noise that spreads the coverage over the globe, cloudy
   * here and clear there. Default: 1 000 000.
   */
  weatherSizeMeters?: number
  /** The size of the largest single clouds or cloud cells, metres: the coarsest scale of the noise that shapes them. Default: 20 000. */
  cloudSizeMeters?: number
  /** Seeds the coverage noise (an integer from 0 to `MAXIMUM_SEED`): the same seed draws the same clouds. Default: 1. */
  seed?: number
  /**
   * Whether the clouds shade the ground, the sea and models from the sun (`registerSunShadow`): about as many noise reads
   * per lit pixel as the clouds take per sky pixel. Needs an atmosphere. Turning it on or off rebuilds the lit shaders
   * once. Default: true.
   */
  shadows?: boolean
}

export interface CloudOptions extends CloudSettings {
  /** Unique on an earth, as every plugin's, and the render pass's name. Default: `'clouds'`. */
  name?: string
  /**
   * How much the clouds cost, read once: `'high'` or `'low'` (fewer octaves of noise: coarser small clouds, for phones;
   * see `CLOUD_QUALITY_LEVELS`), or `'auto'`: low on a touch screen (a coarse pointer), high
   * otherwise. Default: `'auto'`.
   */
  quality?: CloudQuality | 'auto'
}

/** What the clouds cost: `'high'` on desktops, `'low'` on phones. */
export type CloudQuality = 'high' | 'low'

/** What a quality level draws. */
export interface CloudQualityLevel {
  /** Octaves of the weather noise, from `weatherSizeMeters` down by halves. */
  weatherOctaves: number
  /** Octaves of the clouds' noise, from `cloudSizeMeters` down by halves. Octaves finer than a few pixels are skipped. */
  cloudOctaves: number
  /**
   * The most steps through the layer's thickness (`thicknessMeters`) at a slant; 0 draws a sheet at mid-height. Views where
   * the thickness spans under two pixels (from orbit, looking down) take one sample either way.
   */
  thicknessSteps: number
}

export const CLOUD_QUALITY_LEVELS: Readonly<Record<CloudQuality, Readonly<CloudQualityLevel>>> = {
  // Weather down to about 60 km, clouds down to about 600 m with the default sizes.
  high: { weatherOctaves: 5, cloudOctaves: 6, thicknessSteps: 12 },
  // Weather down to about 125 km, clouds down to about 2.5 km: a third fewer noise reads near the clouds.
  low: { weatherOctaves: 4, cloudOctaves: 4, thicknessSteps: 0 },
}

/** The settings with defaults filled in, as `clouds.state` reports them. */
export interface CloudState {
  readonly altitudeMeters: number
  readonly thicknessMeters: number
  readonly coverage: number
  readonly densityScale: number
  readonly windMetersPerSecond: number
  readonly weatherSizeMeters: number
  readonly cloudSizeMeters: number
  readonly seed: number
  readonly shadows: boolean
}

/** The optical depth of the thickest cloud at `densityScale` 1: a cumulus a kilometre or two thick. */
export const CLOUD_MAXIMUM_OPTICAL_DEPTH = 32
/** The single-scattering albedo of cloud droplets in visible light: almost no absorption. */
const CLOUD_ALBEDO = 0.95
/** The forward lobe's asymmetry for the light through thin cloud seen against the sun (its silver lining). */
const FORWARD_ASYMMETRY = 0.6
/** How fast the clouds reshape: about once in the time the wind takes to cross four of the largest. */
const EVOLUTION_RATE = 0.25
/** The evolution wraps after this many noise cells, keeping float32 precision (a jump every few days at 20 m/s). */
const EVOLUTION_PERIOD = 256
/** How far the weather noise spreads the coverage either way around its mean. */
const WEATHER_CONTRAST = 1.6
/** Each octave of the clouds' noise against the one before: over a half, ragged edges and small clouds that show up close. */
const CLOUD_PERSISTENCE = 0.62
/** The clouds' soft edge in noise units, with all their octaves drawn and with none (far away). */
const RESOLVED_EDGE_WIDTH = 0.03
const UNRESOLVED_EDGE_WIDTH = 0.2
/**
 * Share of a top lit at a low sun that the clouds' lumps, which a flat shell does not draw, catch anyway: their
 * flanks face the sun, so clouds stay bright towards sunset instead of fading with the sun's height.
 */
const LUMP_LIGHT_SHARE = 0.35
/**
 * Scales the summed noise so that its spread matches `COVERAGE_NOISE_SPREAD`: three's Perlin noise mostly stays within
 * ±0.5, and octaves halving in amplitude narrow it further.
 */
const NOISE_GAIN = 1.25
/** The noise skips octaves whose wavelength is under this many pixels: they would only shimmer. */
const SMALLEST_OCTAVE_PIXELS = 3
/** Without an atmosphere: the clouds' colour from above and below, as a share of white. */
const UNLIT_TOP = 0.95
const UNLIT_BASE = 0.6

const DEFAULTS: CloudState = {
  altitudeMeters: 3000,
  thicknessMeters: 1500,
  coverage: 0.5,
  densityScale: 1,
  windMetersPerSecond: 0,
  weatherSizeMeters: 1_000_000,
  cloudSizeMeters: 20_000,
  seed: 1,
  shadows: true,
}

/** `'low'` on a touch screen (a coarse pointer, as phones and tablets have), `'high'` otherwise or without a window. */
export function detectCloudQuality(): CloudQuality {
  const query = (globalThis as { matchMedia?: (query: string) => { matches: boolean } }).matchMedia
  return typeof query === 'function' && query('(pointer: coarse)').matches ? 'low' : 'high'
}

/** Fills in the defaults and checks the settings, throwing an error that states the fix. */
export function resolveCloudState(settings: CloudSettings): CloudState {
  const state: Record<keyof CloudState, unknown> = { ...DEFAULTS }
  for (const key of Object.keys(DEFAULTS) as (keyof CloudState)[]) {
    const value = settings[key]
    if (value !== undefined) state[key] = value
  }
  return checkCloudState(state as unknown as CloudState)
}

/** Checks resolved settings, throwing an error that states the fix. */
function checkCloudState(state: CloudState): CloudState {
  const { altitudeMeters, coverage, densityScale, windMetersPerSecond, weatherSizeMeters, cloudSizeMeters, seed } = state
  if (!Number.isFinite(state.thicknessMeters) || state.thicknessMeters < 0 || state.thicknessMeters > 10_000) {
    throw new Error(`Clouds: thicknessMeters must be between 0 (a flat sheet) and 10000, got ${String(state.thicknessMeters)}.`)
  }
  if (!Number.isFinite(altitudeMeters) || altitudeMeters < 100 || altitudeMeters > 20_000) {
    throw new Error(`Clouds: altitudeMeters must be between 100 and 20000 (clouds form in the troposphere), got ${String(altitudeMeters)}.`)
  }
  if (!Number.isFinite(coverage) || coverage < 0 || coverage > 1) throw new Error(`Clouds: coverage must be between 0 (clear) and 1 (overcast), got ${String(coverage)}.`)
  if (!Number.isFinite(densityScale) || densityScale < 0) throw new Error(`Clouds: densityScale must be 0 or more (1 is the default thickness), got ${String(densityScale)}.`)
  if (!Number.isFinite(windMetersPerSecond)) throw new Error(`Clouds: windMetersPerSecond must be a finite number of metres per second, got ${String(windMetersPerSecond)}.`)
  if (!Number.isFinite(cloudSizeMeters) || cloudSizeMeters < 500) {
    throw new Error(`Clouds: cloudSizeMeters must be at least 500 (single clouds are a few kilometres), got ${String(cloudSizeMeters)}.`)
  }
  if (!Number.isFinite(weatherSizeMeters) || weatherSizeMeters < cloudSizeMeters) {
    throw new Error(`Clouds: weatherSizeMeters must be at least cloudSizeMeters (weather systems are hundreds of kilometres), got ${String(weatherSizeMeters)}.`)
  }
  if (typeof state.shadows !== 'boolean') throw new Error(`Clouds: shadows must be true or false, got ${String(state.shadows)}.`)
  if (!Number.isInteger(seed) || seed < 0 || seed > MAXIMUM_SEED) throw new Error(`Clouds: seed must be an integer from 0 to ${MAXIMUM_SEED}, got ${String(seed)}.`)
  return state
}

/** The largest seed: beyond it the noise offsets lose precision and seeds start drawing the same clouds. */
export const MAXIMUM_SEED = 2 ** 31 - 1

/** The uniforms that follow one pipeline's camera (`Clouds.createViewNodes`). */
export interface CloudViewNodes {
  /** The camera's ECEF position, kilometres. */
  cameraKilometers: UniformNode<'vec3', Vector3>
  /**
   * The camera's position divided by the radii of the layer's mid-height shell, and `|that|² - 1` (above it when
   * positive); the same for the layer's base and top.
   */
  scaledCamera: UniformNode<'vec3', Vector3>
  scaledOffset: UniformNode<'float', number>
  scaledCameraBase: UniformNode<'vec3', Vector3>
  scaledOffsetBase: UniformNode<'float', number>
  scaledCameraTop: UniformNode<'vec3', Vector3>
  scaledOffsetTop: UniformNode<'float', number>
  /** 0 to 1: the flat map and the camera's nearness to the layer fade the clouds (hidden inside it). */
  visibility: UniformNode<'float', number>
}

/** What a pixel's ray finds of the clouds (`Clouds.build`, `Clouds.marchThickness`): shader variables. */
export interface CloudHit {
  /** Along the ray, kilometres; negative while nothing is found. */
  distanceKilometers: Node<'float'>
  /** ECEF, kilometres. */
  point: Node<'vec3'>
  /** Upwards through the cloud, and along the view. */
  opticalDepth: Node<'float'>
  viewOpticalDepth: Node<'float'>
  /** 1 lit as a cloud's top, 0 as its base. */
  fromAbove: Node<'float'>
}

/** Bound until a coverage map loads: one clear texel. */
const PLACEHOLDER_TEXTURE = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1)
// Filtered as the maps are, so that swapping one in never changes the shader's cache key.
PLACEHOLDER_TEXTURE.minFilter = LinearFilter
PLACEHOLDER_TEXTURE.magFilter = LinearFilter
PLACEHOLDER_TEXTURE.needsUpdate = true

const scratchPosition = new Vector3()
const scratchSun = new Vector3()

/**
 * A global cloud layer, as a plugin: install it with `<Earth plugins={[clouds]}>`, `earth.addPlugin(clouds)` or
 * `<Clouds>` from `@earthkit/clouds/react`. It needs no input: the coverage is fractal noise on the globe, seeded,
 * drifting with the wind.
 *
 * The clouds are a layer over the whole Earth from `altitudeMeters` up, `thicknessMeters` deep, drawn in the render
 * pipeline's `radiance` stage and hidden by any terrain in front. Where the thickness does not show, each pixel reads
 * a sheet at mid-height (its top seen from above, its base from below); at a slant it steps through the thickness,
 * and dense clouds stand up from the layer. Under `<Atmosphere>` they are lit by its sun and sky at their own height (so they redden at
 * sunset), bright on top and grey underneath as thick cloud is, with a silver lining against the sun, and hazed by
 * the air between them and the camera. Without one they are drawn white, as on a map.
 *
 * They fade out as the camera comes within about a kilometre of the layer (they read as a sheet up close), are hidden
 * inside it, and fade on the way to the flat map. Changing the settings (`setSettings`) updates uniforms only.
 */
export class Clouds implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  protected settingsValue: CloudSettings = {}
  protected stateValue: CloudState = DEFAULTS
  protected readonly qualityValue: CloudQuality
  protected earth: Earth | null = null
  protected context: PluginContext | null = null
  protected coverageMapValue: CloudCoverageMap | null = null
  protected coverageMapFailed = false
  /** Removes the sun shadow registered while `shadows` is on and the clouds are installed. */
  protected removeShadow: (() => void) | null = null
  /** The wind's angle when the map loaded: the map drifts by the angle since. */
  protected mapLoadAngleRadians = 0
  protected readonly mapWindCosine = uniform(1)
  protected readonly mapWindSine = uniform(0)
  /** 1 once the coverage map has loaded: it replaces the procedural weather. */
  protected readonly mapWeight = uniform(0)
  protected readonly coverageTexture = texture(PLACEHOLDER_TEXTURE)

  /** The layer's mid-height shell (the sheet drawn when the thickness does not show, and where shadows are read), one over its radii. */
  protected readonly inverseRadii = uniform(new Vector3(1, 1, 1))
  protected readonly inverseSquaredRadii = uniform(new Vector3(1, 1, 1))
  /** The layer's base (`altitudeMeters`) and top (plus `thicknessMeters`), one over their radii. */
  protected readonly inverseBaseRadii = uniform(new Vector3(1, 1, 1))
  protected readonly inverseTopRadii = uniform(new Vector3(1, 1, 1))
  protected readonly thicknessKilometers = uniform(DEFAULTS.thicknessMeters / 1000)
  /** 1 on the globe, 0 on the flat map. */
  protected morphVisibility = 1
  /** The clouds' fade on the way to the flat map, for their shadows (the light stays on until the map is flat). */
  protected readonly shadowVisibility = uniform(1)
  /** The clouds' visibility in the last frame drawn, 0 to 1: frames are only asked for while they show. */
  protected lastVisibility = 1
  protected readonly coverage = uniform(DEFAULTS.coverage)
  protected readonly maximumOpticalDepth = uniform(CLOUD_MAXIMUM_OPTICAL_DEPTH)
  protected readonly weatherSizeKilometers = uniform(DEFAULTS.weatherSizeMeters / 1000)
  protected readonly cloudSizeKilometers = uniform(DEFAULTS.cloudSizeMeters / 1000)
  protected readonly seedOffset = uniform(new Vector3())
  /** The wind's drift, as the cosine and sine of a turn about the polar axis. */
  protected readonly windCosine = uniform(1)
  protected readonly windSine = uniform(0)
  protected windAngleRadians = 0
  /** Moves the finer octaves through the noise, so small clouds form and fade as they drift. */
  protected readonly evolution = uniform(0)
  protected readonly sunDirection = uniform(new Vector3(0, 0, 1))

  constructor({ name = 'clouds', quality = 'auto', ...settings }: CloudOptions = {}) {
    if (typeof name !== 'string' || name.length === 0) throw new Error('Clouds: give it a non-empty `name`, or leave it out for "clouds".')
    if (quality !== 'auto' && !Object.hasOwn(CLOUD_QUALITY_LEVELS, quality)) throw new Error(`Clouds: quality must be 'auto', 'high' or 'low', got ${String(quality)}.`)
    this.name = name
    this.qualityValue = quality === 'auto' ? detectCloudQuality() : quality
    this.setSettings(settings)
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
    this.stateValue = state
    const baseKilometers = state.altitudeMeters / 1000
    const thicknessKilometers = state.thicknessMeters / 1000
    setInverseRadii(this.inverseRadii.value, baseKilometers + thicknessKilometers / 2, 1)
    setInverseRadii(this.inverseSquaredRadii.value, baseKilometers + thicknessKilometers / 2, 2)
    setInverseRadii(this.inverseBaseRadii.value, baseKilometers, 1)
    setInverseRadii(this.inverseTopRadii.value, baseKilometers + thicknessKilometers, 1)
    this.thicknessKilometers.value = thicknessKilometers
    this.coverage.value = state.coverage
    this.maximumOpticalDepth.value = CLOUD_MAXIMUM_OPTICAL_DEPTH * state.densityScale
    this.weatherSizeKilometers.value = state.weatherSizeMeters / 1000
    this.cloudSizeKilometers.value = state.cloudSizeMeters / 1000
    // Far apart in the noise for neighbouring seeds; small enough to keep float32 precision.
    const seed = state.seed
    this.seedOffset.value.set(fract(seed * 0.618034) * 97, fract(seed * 0.414214) * 89, fract(seed * 0.732051) * 83)
    if (this.context !== null) this.followShadowSetting(this.context)
    this.earth?.requestFrame()
  }

  /** Registers the clouds' sun shadow, or removes it, as `shadows` says. */
  protected followShadowSetting(context: PluginContext): void {
    if (this.stateValue.shadows && this.removeShadow === null) {
      this.removeShadow = context.registerSunShadow({ name: this.name, transmittance: inputs => this.sunTransmittance(inputs) })
    } else if (!this.stateValue.shadows && this.removeShadow !== null) {
      this.removeShadow()
      this.removeShadow = null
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
    this.mapWeight.value = 0
    this.coverageTexture.value = PLACEHOLDER_TEXTURE
    if (map !== null && this.context !== null) this.loadCoverageMap(map, this.context)
    this.earth?.requestFrame()
  }

  /** Loads `map` and shows it, unless another map (or none) was set meanwhile. */
  protected loadCoverageMap(map: CloudCoverageMap, context: PluginContext): void {
    const loading = map.load().then(
      texture => {
        if (this.coverageMapValue !== map) return
        this.coverageTexture.value = texture
        this.mapWeight.value = 1
        // The map drifts with the wind from now on, not by however far the wind has turned since the install.
        this.mapLoadAngleRadians = this.windAngleRadians
        this.earth?.requestFrame()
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
    if (this.coverageMapValue !== null && this.mapWeight.value === 0 && !this.coverageMapFailed) this.loadCoverageMap(this.coverageMapValue, context)
    context.registerRenderPass({ name: this.name, stage: 'radiance', order: -100, build: inputs => this.build(inputs) })
    this.followShadowSetting(context)
    context.onUpdate(({ deltaSeconds, morph }) => {
      const { windMetersPerSecond, cloudSizeMeters } = this.stateValue
      const seconds = deltaSeconds > 0 && deltaSeconds < 1 ? deltaSeconds : 0
      this.windAngleRadians = (this.windAngleRadians + (windMetersPerSecond * seconds) / WGS84_EQUATORIAL_RADIUS_METERS) % (2 * Math.PI)
      this.windCosine.value = Math.cos(this.windAngleRadians)
      this.windSine.value = Math.sin(this.windAngleRadians)
      this.mapWindCosine.value = Math.cos(this.windAngleRadians - this.mapLoadAngleRadians)
      this.mapWindSine.value = Math.sin(this.windAngleRadians - this.mapLoadAngleRadians)
      this.evolution.value = (this.evolution.value + (Math.abs(windMetersPerSecond) * seconds * EVOLUTION_RATE) / cloudSizeMeters) % EVOLUTION_PERIOD
      this.morphVisibility = 1 - morph
      this.shadowVisibility.value = this.morphVisibility
      const atmosphere = earth.atmosphere
      if (atmosphere !== null) this.sunDirection.value.copy(scratchSun.copy(atmosphere.sunDirectionECEF).normalize())
      return windMetersPerSecond !== 0 && this.morphVisibility > 0 && this.lastVisibility > 0 && this.stateValue.coverage > 0
    })
    context.onDispose(() => {
      if (this.earth === earth) this.earth = null
      if (this.context === context) {
        this.context = null
        // The context removes the shadow itself.
        this.removeShadow = null
      }
    })
  }

  inspect(): CloudState & { quality: CloudQuality; coverageMap: 'none' | 'loading' | 'loaded' | 'failed' } {
    const coverageMap = this.coverageMapValue === null ? 'none' : this.mapWeight.value > 0 ? 'loaded' : this.coverageMapFailed ? 'failed' : 'loading'
    return { ...this.stateValue, quality: this.qualityValue, coverageMap }
  }

  /**
   * The uniforms that follow the camera a pipeline renders with, made per build so that each pipeline (or earth) keeps
   * its own: the camera's position, the shell's quadratic in double precision, and the fade near the shell and on the
   * flat map. Whichever of them a shader reads first updates them all (a few dozen flops).
   */
  protected createViewNodes(camera: Camera): CloudViewNodes {
    const nodes: CloudViewNodes = {
      cameraKilometers: uniform(new Vector3()),
      scaledCamera: uniform(new Vector3()),
      scaledOffset: uniform(0),
      scaledCameraBase: uniform(new Vector3()),
      scaledOffsetBase: uniform(0),
      scaledCameraTop: uniform(new Vector3()),
      scaledOffsetTop: uniform(0),
      visibility: uniform(1),
    }
    const scale = (target: Vector3, position: Vector3, inverse: Vector3): number =>
      target.set((position.x / 1000) * inverse.x, (position.y / 1000) * inverse.y, (position.z / 1000) * inverse.z).lengthSq() - 1
    // Every one of these uniforms asks for it; once per render is enough.
    let lastRender: unknown = null
    const follow = (frame: { renderId?: number; frameId?: number }): void => {
      const render = frame.renderId ?? frame.frameId
      if (render !== undefined && render === lastRender) return
      lastRender = render ?? null
      camera.updateMatrixWorld()
      const position = scratchPosition.setFromMatrixPosition(camera.matrixWorld)
      nodes.cameraKilometers.value.copy(position).divideScalar(1000)
      nodes.scaledOffset.value = scale(nodes.scaledCamera.value, position, this.inverseRadii.value)
      nodes.scaledOffsetBase.value = scale(nodes.scaledCameraBase.value, position, this.inverseBaseRadii.value)
      nodes.scaledOffsetTop.value = scale(nodes.scaledCameraTop.value, position, this.inverseTopRadii.value)
      // Fades within about a kilometre of the layer, above or below it, and inside it.
      const height = heightAboveEllipsoid(position)
      const { altitudeMeters, thicknessMeters } = this.stateValue
      const metersFromLayer = Math.max(altitudeMeters - height, height - altitudeMeters - thicknessMeters, 0)
      nodes.visibility.value = this.morphVisibility * cloudNearFade(metersFromLayer)
      this.lastVisibility = nodes.visibility.value
    }
    for (const node of Object.values(nodes)) (node as UniformNode<'float', number>).onRenderUpdate(follow)
    return nodes
  }

  /** The render pass: the clouds over the stage's colour (the scene with its sky and haze). */
  protected build({ color, depth, camera, atmosphere }: RenderPassInputs): Node {
    const perspective = camera as PerspectiveCamera
    if (perspective.isPerspectiveCamera !== true) throw new Error('Clouds: only perspective cameras are supported.')
    const projectionMatrixInverse = uniform(new Matrix4()).onRenderUpdate((_, self) => void self.value.copy(camera.projectionMatrixInverse))
    const cameraWorldMatrix = uniform(new Matrix4()).onRenderUpdate((_, self) => void self.value.copy(camera.matrixWorld))
    const view = this.createViewNodes(camera)
    const { cameraKilometers, scaledCamera, scaledOffset, visibility } = view
    const near = uniform(1).onRenderUpdate(() => perspective.near)
    const far = uniform(1).onRenderUpdate(() => perspective.far)
    // The projection's vertical scale: one over the tangent of half the field of view.
    const focal = uniform(1).onRenderUpdate(() => camera.projectionMatrix.elements[5])
    const alongRay = atmosphere?.createAerialPerspectiveAlongRay(camera) ?? null
    const { thicknessSteps } = CLOUD_QUALITY_LEVELS[this.qualityValue]

    return Fn((_: unknown, builder: NodeBuilder) => {
      const renderer = builder.renderer
      const logarithmicDepth = renderer.logarithmicDepthBuffer && !renderer.reversedDepthBuffer
      const viewDirection = getViewPosition(screenUV, float(0.5), projectionMatrixInverse).normalize().toConst()
      const direction = cameraWorldMatrix.mul(vec4(viewDirection, 0)).xyz.normalize().toConst()
      const result = vec4(color).toVar()

      If(visibility.greaterThan(0).and(this.coverage.greaterThan(0)), () => {
        const viewZ = logarithmicDepth ? logarithmicDepthToViewZ(depth, near, far) : perspectiveDepthToViewZ(depth, near, far)
        const sceneKilometers = select(isBackgroundDepth(depth), float(1e9), viewZ.div(viewDirection.z).div(1000)).toConst()
        // A pixel's width at one kilometre, kilometres.
        const pixelPerKilometer = float(2).div(focal.mul(screenSize.y)).toConst()
        // What the sheet or the steps through the thickness find: the cloud's point, its optical depth upwards and along
        // the view, how far it is lit as a top (1) or a base (0), and its distance (negative: none).
        const hit: CloudHit = {
          distanceKilometers: float(-1).toVar(),
          point: vec3(0).toVar(),
          opticalDepth: float(0).toVar(),
          viewOpticalDepth: float(0).toVar(),
          fromAbove: float(0).toVar(),
        }
        // How many pixels the layer's thickness spans where it must be stepped through; 0 where one sample does.
        const marchPixels = float(0).toVar()
        // The ray against the mid-height shell, scaled to a unit sphere: |o' + t d'|² = 1.
        const sheet = shellCrossing(scaledCamera, scaledOffset, direction.mul(this.inverseRadii))
        If(sheet.hits, () => {
          const outside = scaledOffset.greaterThan(0)
          // Above the shell its top (the near hit), under it its base (the far hit).
          const distanceKilometers = select(outside, sheet.near, sheet.far).toConst()
          If(distanceKilometers.greaterThan(0), () => {
            const point = cameraKilometers.add(direction.mul(distanceKilometers)).toConst()
            const up = point.mul(this.inverseSquaredRadii).normalize().toConst()
            const incidence = max(abs(dot(direction, up)), 0.02).toConst()
            // A pixel's size on the shell, kilometres: wider at grazing angles.
            const footprintKilometers = distanceKilometers.mul(pixelPerKilometer).div(incidence).toConst()
            const inFront = distanceKilometers.lessThan(sceneKilometers)
            const sampleSheet = (): void => {
              const density = this.density(point, footprintKilometers).toConst()
              If(density.greaterThan(0), () => {
                hit.distanceKilometers.assign(distanceKilometers)
                hit.point.assign(point)
                hit.opticalDepth.assign(density.mul(this.maximumOpticalDepth))
                hit.viewOpticalDepth.assign(hit.opticalDepth.div(incidence))
                // Lit as the steps light a cloud's dome, so the two meet without a seam.
                hit.fromAbove.assign(select(outside, saturate(density.mul(DOME_TOP_LIGHT_GAIN)), float(0)))
              })
            }
            if (thicknessSteps === 0) If(inFront, sampleSheet)
            else {
              // How far apart on the screen the layer's base and top are along this pixel, in pixels: its thickness only
              // shows at a slant, close enough.
              const thicknessPixels = this.thicknessKilometers.mul(sqrt(float(1).sub(incidence.mul(incidence)))).div(incidence).div(footprintKilometers)
              // Terrain in front of the mid-height shell may still stand in the layer (a mountain): clouds can hide its slopes.
              If(inFront.and(thicknessPixels.lessThan(2)), sampleSheet).Else(() => {
                marchPixels.assign(max(thicknessPixels, 2))
              })
            }
          })
        })
        if (thicknessSteps > 0) {
          // Above the layer, a ray can pass over the mid-height shell and still cross the top of the layer, at the limb.
          If(sheet.hits.not().and(view.scaledOffsetTop.greaterThan(0)), () => {
            marchPixels.assign(1e6)
          })
          // One march in the shader, for both cases: it is the costly part to compile.
          If(marchPixels.greaterThan(0), () => {
            this.marchThickness(view, direction, sceneKilometers, pixelPerKilometer, marchPixels, thicknessSteps, hit)
          })
        }
        const alpha = float(0).toVar()
        const light = vec3(0).toVar()
        If(hit.distanceKilometers.greaterThanEqual(0), () => {
          alpha.assign(cloudOpacity(hit.viewOpticalDepth).mul(visibility))
          const up = hit.point.mul(this.inverseSquaredRadii).normalize()
          light.assign(this.light(atmosphere, hit.point, up, direction, hit.opticalDepth, hit.viewOpticalDepth, alpha, hit.fromAbove, visibility))
        })
        const hazeKilometers = hit.distanceKilometers
        If(alpha.greaterThan(0), () => {
          const hazed = vec3(light).toVar()
          if (alongRay !== null) {
            const air = alongRay(hazeKilometers.mul(1000), direction)
            hazed.assign(light.mul(air.transmittance).add(air.radiance.mul(alpha)))
          }
          result.assign(vec4(color.rgb.mul(float(1).sub(alpha)).add(hazed), color.a.add(alpha.mul(float(1).sub(color.a)))))
        })
      })
      return result
    })()
  }

  /**
   * The clouds through the layer's thickness, for a pixel that sees it at a slant: up to `maximumSteps` steps from where
   * the ray enters the layer to where it leaves it (or meets the scene). The clouds are a height field over the base
   * (dense clouds stand taller), and the first one the ray meets is drawn as the sheet draws its clouds: its top from
   * above, its base from below, or its dome's flank between. Writes it to `hit`. Steps far apart (long chords towards
   * the horizon) read coarser noise, so far clouds soften rather than alias.
   */
  protected marchThickness(
    view: CloudViewNodes,
    direction: Node<'vec3'>,
    sceneKilometers: Node<'float'>,
    pixelPerKilometer: Node<'float'>,
    thicknessPixels: Node<'float'>,
    maximumSteps: number,
    hit: CloudHit,
  ): void {
    const { cameraKilometers, scaledCameraBase, scaledOffsetBase, scaledCameraTop, scaledOffsetTop } = view
    const base = shellCrossing(scaledCameraBase, scaledOffsetBase, direction.mul(this.inverseBaseRadii))
    const top = shellCrossing(scaledCameraTop, scaledOffsetTop, direction.mul(this.inverseTopRadii))
    const aboveTop = scaledOffsetTop.greaterThan(0)
    const belowBase = scaledOffsetBase.lessThan(0)
    // Looking down onto the base from above it, the ray leaves the layer there; otherwise through the top.
    const meetsBase = base.hits.and(base.near.greaterThan(0)).and(belowBase.not())
    const enter = select(aboveTop, top.near, select(belowBase, base.far, float(0))).toConst()
    const leave = min(select(meetsBase, base.near, top.far), sceneKilometers).toConst()
    If(top.hits.and(leave.greaterThan(enter)).and(leave.greaterThan(0)), () => {
      const steps = clamp(ceil(thicknessPixels.div(3)), 3, maximumSteps).toConst()
      const stepKilometers = leave.sub(enter).div(steps).toConst()
      const hitDistance = float(-1).toVar()
      const hitDensity = float(0).toVar()
      const fromAbove = float(0).toVar()
      const previousGap = float(0).toVar()
      const previousDistance = float(0).toVar()
      const previousDensity = float(0).toVar()
      // Parallax occlusion mapping through the height field: each step's cloud rises from the base to the thickness
      // times its density; the first step inside one ends the search, and the crossing is found between it and the step
      // before (the secant), so the clouds' outlines are smooth without more steps.
      Loop(maximumSteps + 1, ({ i }) => {
        If(float(i).greaterThan(steps), () => {
          Break()
        })
        const distanceKilometers = enter.add(float(i).mul(stepKilometers)).toConst()
        const point = cameraKilometers.add(direction.mul(distanceKilometers)).toConst()
        // Height above the base: the point's distance from the centre less the base's radius in its direction.
        const radius = point.length()
        const heightKilometers = radius.sub(radius.div(point.mul(this.inverseBaseRadii).length())).toConst()
        // Detail finer than a step would only alias between neighbouring pixels: it is left out (the clouds' edges widen
        // instead), so long steps towards the horizon draw smooth, softer clouds.
        const density = this.density(point, max(distanceKilometers.mul(pixelPerKilometer), stepKilometers.div(SMALLEST_OCTAVE_PIXELS))).toConst()
        // How far above the cloud's top the step is: inside it when not positive.
        const gap = heightKilometers.sub(density.mul(this.thicknessKilometers)).toConst()
        If(gap.lessThanEqual(0).and(density.greaterThan(MARCH_SMALLEST_DENSITY)), () => {
          If(i.equal(0).or(previousGap.lessThanEqual(0)), () => {
            // Already inside a cloud where the ray enters the layer (its base, seen from below), or after a step in air
            // too thin to count: this step is the hit.
            hitDistance.assign(distanceKilometers)
            hitDensity.assign(density)
          }).Else(() => {
            const share = saturate(previousGap.div(previousGap.sub(gap)))
            hitDistance.assign(previousDistance.add(stepKilometers.mul(share)))
            hitDensity.assign(mix(previousDensity, density, share))
          })
          // On the cloud's dome, which rises with the density: lit as a top near its summit, greyer down its flanks;
          // from below the layer, a base.
          fromAbove.assign(select(belowBase, float(0), saturate(hitDensity.mul(DOME_TOP_LIGHT_GAIN))))
          Break()
        })
        previousGap.assign(gap)
        previousDistance.assign(distanceKilometers)
        previousDensity.assign(density)
      })
      If(hitDistance.greaterThanEqual(0), () => {
        const point = cameraKilometers.add(direction.mul(hitDistance)).toConst()
        const up = point.mul(this.inverseSquaredRadii).normalize()
        hit.distanceKilometers.assign(hitDistance)
        hit.point.assign(point)
        hit.opticalDepth.assign(hitDensity.mul(this.maximumOpticalDepth))
        hit.viewOpticalDepth.assign(hit.opticalDepth.div(max(abs(dot(direction, up)), 0.02)))
        hit.fromAbove.assign(fromAbove)
      })
    })
  }

  /**
   * The share of the direct light that reaches a lit fragment through the clouds (the sun shadow): the clouds where the
   * ray towards the light leaves the shell, with the opacity they are drawn with, through their optical depth along the
   * slant. Fragments above the shell (a high mountain) are in the clear, and the shadows fade with the clouds on the way to the
   * flat map.
   */
  protected sunTransmittance({ positionKilometers, lightDirection, pixelSizeKilometers }: SunShadowInputs): Node<'float'> {
    return Fn(() => {
      const transmittance = float(1).toVar()
      If(this.coverage.greaterThan(0).and(this.shadowVisibility.greaterThan(0)), () => {
        // The ray against the shell scaled to a unit sphere, from beneath it: the far root. In float32, the fragment's
        // height under the shell comes out within a metre.
        const scaledOrigin = positionKilometers.mul(this.inverseRadii).toConst()
        const scaledDirection = lightDirection.mul(this.inverseRadii).toConst()
        const a = dot(scaledDirection, scaledDirection).toConst()
        const b = dot(scaledOrigin, scaledDirection).toConst()
        const scaledOffset = dot(scaledOrigin, scaledOrigin).sub(1).toConst()
        If(scaledOffset.lessThan(0), () => {
          const distanceKilometers = b.negate().add(sqrt(max(b.mul(b).sub(a.mul(scaledOffset)), 0))).div(a)
          const point = positionKilometers.add(lightDirection.mul(distanceKilometers)).toConst()
          const up = point.mul(this.inverseSquaredRadii).normalize()
          const density = this.density(point, pixelSizeKilometers).toConst()
          If(density.greaterThan(0), () => {
            const slantOpticalDepth = density.mul(this.maximumOpticalDepth).div(max(dot(lightDirection, up), 0.05))
            const transmitted = float(1).div(slantOpticalDepth.mul(0.75 * (1 - CLOUD_ASYMMETRY)).add(1))
            transmittance.assign(mix(float(1), pow(transmitted, 3), this.shadowVisibility))
          })
        })
      })
      return transmittance
    })() as unknown as Node<'float'>
  }

  /**
   * The cloud's density at a point of the shell, 0 to 1, from two fractal noises over the globe: the weather spreads the
   * coverage (cloudy here, clear there, around `coverage` on average), and the clouds' own noise, thresholded by that
   * local coverage, shapes single clouds with cores thicker than their edges. Octaves finer than
   * `SMALLEST_OCTAVE_PIXELS` pixels are left out, so it does not shimmer and from far away costs few noise reads.
   */
  protected density(point: Node<'vec3'>, footprintKilometers: Node<'float'>): Node<'float'> {
    const drifted = vec3(
      // `noisePointForWind`: the point turned back by the wind's angle, so the clouds move east.
      point.x.mul(this.windCosine).add(point.y.mul(this.windSine)),
      point.y.mul(this.windCosine).sub(point.x.mul(this.windSine)),
      point.z,
    ).toConst()
    const { weatherOctaves, cloudOctaves } = CLOUD_QUALITY_LEVELS[this.qualityValue]
    const localCoverage = float(0).toVar()
    If(this.mapWeight.greaterThan(0.5), () => {
      // The map in plate carrée, drifted by the wind since it loaded, at the point's longitude and (geocentric, within 0.2° of geodetic) latitude.
      const mapPoint = vec3(
        point.x.mul(this.mapWindCosine).add(point.y.mul(this.mapWindSine)),
        point.y.mul(this.mapWindCosine).sub(point.x.mul(this.mapWindSine)),
        point.z,
      )
      const longitude = atan(mapPoint.y, mapPoint.x)
      const latitude = asin(mapPoint.z.div(mapPoint.length()))
      const mapped = this.coverageTexture.sample(vec2(longitude.div(2 * Math.PI).add(0.5), float(0.5).sub(latitude.div(Math.PI)))).r
      localCoverage.assign(saturate(mapped.add(this.coverage.sub(0.5).mul(2))))
    }).Else(() => {
      const weather = this.fractalNoise(drifted.div(this.weatherSizeKilometers).add(this.seedOffset), this.weatherSizeKilometers, footprintKilometers, weatherOctaves, 0, 0, 0.5)
      localCoverage.assign(saturate(this.coverage.add(weather.value.sub(0.5).mul(WEATHER_CONTRAST))))
    })
    const cloud = this.fractalNoise(drifted.div(this.cloudSizeKilometers).add(this.seedOffset.yzx), this.cloudSizeKilometers, footprintKilometers, cloudOctaves, 100, 1, CLOUD_PERSISTENCE)
    // `coverageThreshold`, per pixel. Where the clouds' octaves are too fine to draw, the noise is its mean, 0.5, and
    // the threshold alone would cut the weather's coverage into hard blobs: the edge widens instead, so far clouds
    // thin out over the weather's partly cloudy areas.
    const threshold = float(0.5).add(float(0.5).sub(localCoverage).mul(2 * COVERAGE_NOISE_SPREAD)).toConst()
    const edgeWidth = mix(float(UNRESOLVED_EDGE_WIDTH), float(RESOLVED_EDGE_WIDTH), cloud.shown).toConst()
    const edge = smoothstep(threshold.sub(edgeWidth), threshold.add(edgeWidth), cloud.value)
    const core = saturate(cloud.value.sub(threshold).div(COVERAGE_NOISE_SPREAD)).mul(0.6).add(0.4)
    return edge.mul(core).mul(saturate(this.coverage.mul(50))) as unknown as Node<'float'>
  }

  /**
   * Fractal noise at `position`, normalised to about 0.5 ± `COVERAGE_NOISE_SPREAD`: `octaves` octaves of Perlin noise
   * from `sizeKilometers` down by halves, each `persistence` times the amplitude of the one before, each faded out as it nears `SMALLEST_OCTAVE_PIXELS` pixels (and not read at
   * all below). `shown` is the share of the noise's amplitude that was drawn.
   */
  protected fractalNoise(
    position: Node<'vec3'>,
    sizeKilometers: Node<'float'>,
    footprintKilometers: Node<'float'>,
    octaves: number,
    offset: number,
    evolution: number,
    persistence: number,
  ): { value: Node<'float'>; shown: Node<'float'> } {
    const sum = float(0).toVar()
    const shown = float(0).toVar()
    let amplitudes = 0
    for (let octave = 0; octave < octaves; octave++) {
      const frequency = 2 ** octave
      const amplitude = persistence ** octave
      amplitudes += amplitude
      const wavelengthKilometers = sizeKilometers.div(frequency)
      const weight = saturate(wavelengthKilometers.div(footprintKilometers.mul(SMALLEST_OCTAVE_PIXELS)).sub(1)).toConst()
      If(weight.greaterThan(0), () => {
        // Each octave from its own corner of the noise; the clouds' octaves drift through it as they reshape.
        const corner = vec3(offset + octave * 17.13, offset + octave * 31.71, offset + octave * 7.37).add(vec3(0, 0, this.evolution.mul(evolution / (1 + octave))))
        sum.addAssign(mx_noise_float(position.mul(frequency).add(corner)).mul(weight.mul(amplitude)))
        shown.addAssign(weight.mul(amplitude))
      })
    }
    return { value: sum.div(amplitudes).mul(NOISE_GAIN).add(0.5), shown: shown.div(amplitudes) }
  }

  /**
   * The cloud's light towards the camera, premultiplied by its coverage: sunlight and skylight on its top, reflected
   * up, or let through down by the two-stream approximation (grey beneath when thick), plus sunlight
   * scattered forward through thin cloud seen against the sun. `fromAbove` is 1 for its top, 0 for its base, and between
   * for a cloud's side seen through the layer's thickness.
   */
  protected light(
    atmosphere: Atmosphere | null,
    point: Node<'vec3'>,
    up: Node<'vec3'>,
    direction: Node<'vec3'>,
    opticalDepth: Node<'float'>,
    viewOpticalDepth: Node<'float'>,
    alpha: Node<'float'>,
    fromAbove: Node<'float'>,
    visibility: Node<'float'>,
  ): Node<'vec3'> {
    const transmitted = float(1).div(opticalDepth.mul(0.75 * (1 - CLOUD_ASYMMETRY)).add(1)).toConst()
    if (atmosphere === null) {
      const shade = mix(float(UNLIT_BASE).add(transmitted.mul(UNLIT_TOP - UNLIT_BASE)), float(UNLIT_TOP), fromAbove)
      return vec3(shade).mul(alpha) as unknown as Node<'vec3'>
    }
    const { sun, sky, moon } = atmosphere.getSunAndSkyIlluminanceNode(point, up)
    const sunCosine = dot(up, this.sunDirection).toConst()
    // The Moon lights the tops as a faint sun from its own direction (0 by day), so night clouds stand out against the moonlit sky.
    const irradiance = sun.mul(lightOnTop(sunCosine)).add(moon.mul(lightOnTop(dot(up, atmosphere.context.nightSky.moonDirection)))).add(sky)
    // From above, a white diffuse reflector over what it hides; from below, the share the layer lets through.
    const diffuse = irradiance.mul(mix(transmitted, float(1), fromAbove).mul(CLOUD_ALBEDO / Math.PI)).mul(alpha)
    // Henyey-Greenstein's forward lobe, single scattered through the layer (τ e^-τ), only from beneath a sunlit cloud.
    const g = FORWARD_ASYMMETRY
    const scatteringCosine = dot(direction, this.sunDirection)
    const phase = float((1 - g * g) / (4 * Math.PI)).div(pow(float(1 + g * g).sub(scatteringCosine.mul(2 * g)), 1.5))
    const throughLayer = viewOpticalDepth.mul(exp(viewOpticalDepth.negate()))
    const forward = sun.mul(phase.mul(throughLayer).mul(float(1).sub(fromAbove).mul(smoothstep(0, 0.05, sunCosine))).mul(visibility))
    return diffuse.add(forward) as unknown as Node<'vec3'>
  }
}

/** Sets `target` to one over the radii (`power` 1) or their squares (2) of the ellipsoid lifted by `altitudeKilometers`. */
function setInverseRadii(target: Vector3, altitudeKilometers: number, power: number): void {
  const equatorial = WGS84_EQUATORIAL_RADIUS_METERS / 1000 + altitudeKilometers
  const polar = WGS84_POLAR_RADIUS_METERS / 1000 + altitudeKilometers
  target.set(1 / equatorial ** power, 1 / equatorial ** power, 1 / polar ** power)
}

/** How much of a cloud's dome is lit as its top, by its density there: over 1 / this, all of it. */
const DOME_TOP_LIGHT_GAIN = 1.5
/**
 * The share of a light from `cosine` (against the vertical) that a cloud's top catches: its flat share, plus what its
 * lumps facing the light catch at a low angle (`LUMP_LIGHT_SHARE`).
 */
function lightOnTop(cosine: Node<'float'>): Node<'float'> {
  return max(cosine, 0).mul(1 - LUMP_LIGHT_SHARE).add(smoothstep(-0.05, 0.15, cosine).mul(LUMP_LIGHT_SHARE)) as unknown as Node<'float'>
}

/** Below this density the steps through the thickness see clear air: no cloud rises from it. */
const MARCH_SMALLEST_DENSITY = 0.01

/**
 * What a cloud hides of what is behind it, from its optical depth along the view: light through it diffusely (two-stream)
 * counts as hidden only in part, so thin cloud veils the ground instead of darkening it; thick cloud hides it all.
 */
function cloudOpacity(viewOpticalDepth: Node<'float'>): Node<'float'> {
  const transmitted = float(1).div(viewOpticalDepth.mul(0.75 * (1 - CLOUD_ASYMMETRY)).add(1))
  return float(1).sub(pow(transmitted, 3)) as unknown as Node<'float'>
}

/**
 * A ray from a camera against a shell scaled to a unit sphere (`scaledCamera`, `scaledOffset` from the CPU in double
 * precision; `scaledDirection` the direction over the shell's radii): whether it meets it and both roots, near and far.
 */
function shellCrossing(scaledCamera: Node<'vec3'>, scaledOffset: Node<'float'>, scaledDirection: Node<'vec3'>): { hits: Node<'bool'>; near: Node<'float'>; far: Node<'float'> } {
  const a = dot(scaledDirection, scaledDirection).toConst()
  const b = dot(scaledCamera, scaledDirection).toConst()
  const discriminant = b.mul(b).sub(a.mul(scaledOffset)).toConst()
  const root = sqrt(max(discriminant, 0)).toConst()
  return {
    hits: discriminant.greaterThanEqual(0) as unknown as Node<'bool'>,
    near: b.negate().sub(root).div(a).toConst() as unknown as Node<'float'>,
    far: b.negate().add(root).div(a).toConst() as unknown as Node<'float'>,
  }
}

function fract(value: number): number {
  return value - Math.floor(value)
}

/** Height above the WGS84 ellipsoid along the radial direction: within metres of the geodetic height near the ground. */
function heightAboveEllipsoid(position: Vector3): number {
  const radius = position.length()
  if (radius === 0) return -WGS84_POLAR_RADIUS_METERS
  const x = position.x / radius
  const y = position.y / radius
  const z = position.z / radius
  const a = WGS84_EQUATORIAL_RADIUS_METERS
  const b = WGS84_POLAR_RADIUS_METERS
  return radius - 1 / Math.sqrt((x * x + y * y) / (a * a) + (z * z) / (b * b))
}
