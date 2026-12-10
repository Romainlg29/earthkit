import { compileInBackground } from '@earthkit/globe/rendering'
import {
  createScreenCameraNodes,
  getHeightAboveEllipsoidMeters,
  henyeyGreenstein,
  interleavedGradientNoise,
  screenViewDirection,
  viewToWorldDirection,
  viewZFromDepth,
} from '@earthkit/globe/nodes'
import {
  PLUGIN_API_VERSION,
  type EarthPlugin,
  type PluginContext,
  type RenderPassInputs,
  type SkyLayerInputs,
  type SunShadowInputs,
} from '@earthkit/globe/plugin'
import { type Atmosphere, type Earth } from '@earthkit/globe'
import { DataTexture, HalfFloatType, LinearFilter, MathUtils, Matrix4, Vector2, Vector3, type Camera, type Material, type PerspectiveCamera } from 'three'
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
  If,
  isBackgroundDepth,
  Loop,
  max,
  min,
  mix,
  mx_noise_float,
  pow,
  rtt,
  saturate,
  screenSize,
  screenUV,
  select,
  smoothstep,
  sqrt,
  texture,
  texture3D,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import type { Node, TextureNode, UniformNode } from 'three/webgpu'

import type { CloudCoverageMap } from './CloudCoverageMap.js'
import { cloudNoiseTextures, createCloudNoiseWorker, generateCloudNoise } from './noise.js'
import { cloudFrameOffset, CloudTemporalNode } from './temporal.js'
import {
  CLOUD_ASYMMETRY,
  cloudNearFade,
  COVERAGE_NOISE_SPREAD,
  weatherCoverageMean,
  WGS84_EQUATORIAL_RADIUS_METERS,
  WGS84_POLAR_RADIUS_METERS,
} from './shell.js'

/** The clouds' settings, all optional: what `Clouds.setSettings` takes and `CloudOptions` extends. Changing them updates uniforms only. */
export interface CloudSettings {
  /** The clouds' height above the ellipsoid, metres: 1000 to 2000 for low cumulus, 6000 and more for high cloud. Default: 3000. */
  altitudeMeters?: number
  /**
   * How far the densest clouds rise above their base at `altitudeMeters`, metres, 0 to 10 000: seen at a slant (towards the
   * horizon, from a plane), thick clouds stand up from the layer and hide one another, and at the `'ultra'` quality the
   * camera flies through them. 0 draws a flat sheet. Not at the `'low'` quality, which draws a sheet at mid-height.
   * Default: 1500.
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
   * Whether the wind blows by the earth's `date` as it changes, not only by the time between frames: scrubbing the time of
   * day carries the clouds as far as the wind would in that time, and back again to the same sky (a coverage map too).
   * Between changes they drift by the time between frames, as without it, and the next change takes that drift into
   * account, so a clock that ticks every second moves them at the wind's speed. A jump of hours carries them hundreds of
   * kilometres; one of days draws an unrelated sky. Default: true.
   */
  windFollowsDate?: boolean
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
   * The kind of cloud the layer forms (`CLOUD_TYPES`): `'stratus'` (a low, flat, smooth sheet a fifth of `thicknessMeters`
   * thick), `'stratocumulus'` (lumpy sheets about two fifths of it), `'cumulus'` (heaped clouds rising up to the full
   * thickness), or `'varied'`: each of those three over regions about half `weatherSizeMeters` across, blending into one
   * another. Seen at a slant and at the `'ultra'` quality. `'cirrus'` draws thin ice streaks drawn out east to west, a
   * flat sheet that lets most light through (`CIRRUS_OPTICAL_DEPTH_SHARE`), never volumetric: for a high layer
   * (`altitudeMeters` 8000 to 12 000) over another. Default: `'varied'`.
   */
  cloudType?: CloudType | 'varied'

  /**
   * Whether the clouds shade the ground, the sea and models from the sun (`registerSunShadow`): about as many noise reads
   * per lit pixel as the clouds take per sky pixel. Needs an atmosphere. Once on, the shadow stays registered while the
   * clouds are installed, turned off by a uniform, so turning it off and on again compiles nothing (clouds installed
   * with it off register none until it is first turned on). Default: true.
   */
  shadows?: boolean
  /**
   * Whether the clouds set the atmosphere's overcast (`sunOcclusion` and `overcastTopMeters`) from their cover over the
   * camera, for a grey sky under them. Turn it off to set those yourself (or let `@earthkit/weather` set them); turning
   * it off puts back the values from before. Default: true.
   */
  overcast?: boolean
}

/** What `new Clouds(...)` takes: the settings plus the plugin's name, quality and noise worker, read once. */
export interface CloudOptions extends CloudSettings {
  /** Unique on an earth, as every plugin's, and the render pass's name. Default: `'clouds'`. */
  name?: string
  /**
   * How much the clouds cost, read once: `'ultra'` (volumetric clouds within `CLOUD_VOLUME_RANGE_METERS` of the camera, to fly
   * through: for desktops with a strong GPU), `'high'` or `'low'` (fewer octaves of noise: coarser small clouds, for
   * phones; see `CLOUD_QUALITY_LEVELS`), or `'auto'`: low on a touch screen (a coarse pointer), ultra otherwise, dropping
   * to high for good if frames near the clouds run slower than `CLOUD_SLOWEST_FRAME_SECONDS`. Default: `'auto'`.
   */
  quality?: CloudQuality | 'auto'
  /**
   * Starts the worker that generates the `'ultra'` quality's 3D noise, read once. Default: `createCloudNoiseWorker`, the
   * package's own, which bundlers that follow `new Worker(new URL(…, import.meta.url))` (Vite, webpack 5, Rollup) load.
   * Pass a factory for your bundler's worker, or null to generate the noise on the main thread (about a second, a row at
   * a time). The noise is generated once per page, by the first clouds installed.
   */
  createNoiseWorker?: (() => Worker) | null
}

/** The kinds of cloud the layer forms: thin high ice streaks, then from the flattest to the most heaped. */
export const CLOUD_TYPES = ['cirrus', 'stratus', 'stratocumulus', 'cumulus'] as const
/** A kind of cloud: `'cirrus'`, `'stratus'`, `'stratocumulus'` or `'cumulus'`. */
export type CloudType = (typeof CLOUD_TYPES)[number]
/** How heaped each type's clouds are, 0 (a flat sheet) to 1 (towering): the share of the thickness they rise to follows. */
const CLOUD_TYPE_HEAPING: Record<CloudType, number> = { cirrus: 0, stratus: 0, stratocumulus: 0.5, cumulus: 1 }

/** Cirrus' optical depth against the other types' at the same `densityScale`: thin ice that lets most light through. */
export const CIRRUS_OPTICAL_DEPTH_SHARE = 0.025
/** How much narrower cirrus' noise is north to south than east to west: streaks along the high winds. */
const CIRRUS_STRETCH = 4
/** Evens out cirrus' folded noise (its median, about a third of the spread, to a half) so its cover matches `coverage`. */
const RIDGE_EVENING_POWER = 0.64

/** What the clouds cost: `'ultra'` for volumetric clouds near the camera (opt-in), `'high'` on desktops, `'low'` on phones. */
export type CloudQuality = 'ultra' | 'high' | 'low'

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
  /**
   * The most steps of the volumetric march through the clouds within `CLOUD_VOLUME_RANGE_METERS` of the camera, where they
   * are a 3D density lit by the sun, the Moon and the sky; 0 draws them as above from any distance.
   */
  volumetricSteps: number
  /**
   * The share of the screen's width and height the clouds are drawn at, each frame with rays offset a little differently,
   * then rebuilt at full resolution from the frames before (`CloudTemporalNode`); 1 draws every pixel every frame.
   */
  resolutionScale: number
}

/** The settings each quality level stands for, from `low` to `ultra`. */
export const CLOUD_QUALITY_LEVELS: Readonly<Record<CloudQuality, Readonly<CloudQualityLevel>>> = {
  // As high, and volumetric near the camera: the costliest by far, every pixel of cloud near the camera steps through it.
  ultra: { weatherOctaves: 5, cloudOctaves: 6, thicknessSteps: 12, volumetricSteps: 96, resolutionScale: 0.5 },
  // Weather down to about 60 km, clouds down to about 600 m with the default sizes.
  // A quarter of the pixels each frame.
  high: { weatherOctaves: 5, cloudOctaves: 6, thicknessSteps: 12, volumetricSteps: 0, resolutionScale: 0.5 },
  // Weather down to about 125 km, clouds down to about 2.5 km: a third fewer noise reads near the clouds.
  low: { weatherOctaves: 4, cloudOctaves: 4, thicknessSteps: 0, volumetricSteps: 0, resolutionScale: 1 },
}

/**
 * At the `'ultra'` quality, how far from the camera the clouds are volumetric, metres: over the last
 * `CLOUD_VOLUME_FADE_SHARE` of it they cross-fade into the layer drawn as at `'high'`.
 */
export const CLOUD_VOLUME_RANGE_METERS = 50_000
/** The share of `CLOUD_VOLUME_RANGE_METERS` over which the volume fades into the far layer. */
export const CLOUD_VOLUME_FADE_SHARE = 0.3

/** The settings with defaults filled in, as `clouds.state` reports them. */
export interface CloudState {
  readonly altitudeMeters: number
  readonly thicknessMeters: number
  readonly coverage: number
  readonly densityScale: number
  readonly windMetersPerSecond: number
  readonly windFollowsDate: boolean
  readonly weatherSizeMeters: number
  readonly cloudSizeMeters: number
  readonly seed: number
  readonly cloudType: CloudType | 'varied'
  readonly shadows: boolean
  readonly overcast: boolean
}

/** The optical depth of the thickest cloud at `densityScale` 1: a cumulus a kilometre or two thick. */
export const CLOUD_MAXIMUM_OPTICAL_DEPTH = 32
/**
 * How much of the sky clouds at `coverage` (the share of the sky they cover, 0 to 1) and `densityScale` hide, for
 * `Atmosphere.sunOcclusion`: their cover, less the light the thin ones let through (their mean optical depth is about half
 * the thickest's).
 *
 * @example
 * import { cloudSunOcclusion } from '@earthkit/clouds'
 *
 * const occlusion = cloudSunOcclusion(0.6, 1)
 */
export const cloudSunOcclusion = (coverage: number, densityScale: number): number => {
  const opacity = 1 - Math.exp(-0.5 * CLOUD_MAXIMUM_OPTICAL_DEPTH * Math.max(densityScale, 0))

  return Math.min(Math.max(coverage, 0), 1) * opacity
}

/**
 * How far, metres, the wind carries the clouds over a frame. When the earth's date changed (`dateChangeSeconds`, negative
 * when it went back), as far as the wind blows in that change, less `freeDriftMeters`, the drift by frame time since the
 * date last changed: at each change the clouds stand where the date puts them, so a clock ticking slower than the frames
 * moves them at the wind's speed, and the same date draws the same sky. Otherwise (`dateChangeSeconds` null) by
 * `deltaSeconds` when it is a usable frame time (over 0 and under a second: not a pause).
 *
 * @example
 * import { cloudDriftMeters } from '@earthkit/clouds'
 *
 * // 10 metres per second over a 16 millisecond frame, with no date change.
 * const driftMeters = cloudDriftMeters(10, 0.016, null, 0)
 */
export const cloudDriftMeters = (windMetersPerSecond: number, deltaSeconds: number, dateChangeSeconds: number | null, freeDriftMeters: number): number => {
  if (dateChangeSeconds !== null) return windMetersPerSecond * dateChangeSeconds - freeDriftMeters

  return deltaSeconds > 0 && deltaSeconds < 1 ? windMetersPerSecond * deltaSeconds : 0
}

/** `densityScale` as the optical depth it gives `cloudType`'s clouds: cirrus' a share of the others'. */
const typeDensityScale = (densityScale: number, cloudType: CloudType | 'varied'): number => {
  return cloudType === 'cirrus' ? densityScale * CIRRUS_OPTICAL_DEPTH_SHARE : densityScale
}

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
  windFollowsDate: true,
  weatherSizeMeters: 1_000_000,
  cloudSizeMeters: 20_000,
  seed: 1,
  cloudType: 'varied',
  shadows: true,
  overcast: true,
}

/**
 * `'low'` on a touch screen (a coarse pointer, as phones and tablets have), `'ultra'` otherwise, `'high'` without a window.
 * With `quality: 'auto'`, the clouds drop from ultra to high if it proves too slow (`CLOUD_SLOWEST_FRAME_SECONDS`).
 *
 * @example
 * import { Clouds, detectCloudQuality } from '@earthkit/clouds'
 *
 * earth.addPlugin(new Clouds({ quality: detectCloudQuality() }))
 */
export const detectCloudQuality = (): CloudQuality => {
  const query = (globalThis as { matchMedia?: (query: string) => { matches: boolean } }).matchMedia

  if (typeof query !== 'function') return 'high'

  return query('(pointer: coarse)').matches ? 'low' : 'ultra'
}

/**
 * With `quality: 'auto'` at `'ultra'`, the median frame time, seconds, over `CLOUD_FRAME_SAMPLES` frames drawn near the
 * clouds (the volume within reach), above which they drop to `'high'` for good: 50 frames per second.
 */
export const CLOUD_SLOWEST_FRAME_SECONDS = 1 / 50
/** How many frames near the clouds `quality: 'auto'` measures before deciding whether ultra is too slow. */
export const CLOUD_FRAME_SAMPLES = 90
/** Longer gaps between frames, seconds, are pauses (a hidden tab), not frame times. */
const MEASURED_FRAME_LONGEST_SECONDS = 2

/**
 * Whether `samples` frame times (seconds) say the volumetric clouds are too slow: their median is over
 * `CLOUD_SLOWEST_FRAME_SECONDS`. A median, so shader compiles and the odd hitch do not count.
 *
 * @example
 * import { framesTooSlow } from '@earthkit/clouds'
 *
 * const tooSlow = framesTooSlow([0.016, 0.017, 0.033, 0.016])
 */
export const framesTooSlow = (samples: readonly number[]): boolean => {
  if (samples.length === 0) return false

  const sorted = [...samples].sort((a, b) => a - b)

  return sorted[Math.floor(sorted.length / 2)]! > CLOUD_SLOWEST_FRAME_SECONDS
}

/**
 * Fills in the defaults and checks the settings, throwing an error that states the fix.
 *
 * @example
 * import { resolveCloudState } from '@earthkit/clouds'
 *
 * const state = resolveCloudState({ coverage: 0.6 })
 */
export const resolveCloudState = (settings: CloudSettings): CloudState => {
  const state: Record<keyof CloudState, unknown> = { ...DEFAULTS }

  for (const key of Object.keys(DEFAULTS) as (keyof CloudState)[]) {
    const value = settings[key]

    if (value !== undefined) state[key] = value
  }

  return checkCloudState(state as unknown as CloudState)
}

/** Checks resolved settings, throwing an error that states the fix. */
const checkCloudState = (state: CloudState): CloudState => {
  const { altitudeMeters, coverage, densityScale, windMetersPerSecond, weatherSizeMeters, cloudSizeMeters, seed } = state

  if (!Number.isFinite(state.thicknessMeters) || state.thicknessMeters < 0 || state.thicknessMeters > 10_000) {
    throw new Error(`Clouds: thicknessMeters must be between 0 (a flat sheet) and 10000, got ${String(state.thicknessMeters)}.`)
  }

  if (!Number.isFinite(altitudeMeters) || altitudeMeters < 100 || altitudeMeters > 20_000) {
    throw new Error(`Clouds: altitudeMeters must be between 100 and 20000 (clouds form in the troposphere), got ${String(altitudeMeters)}.`)
  }

  if (!Number.isFinite(coverage) || coverage < 0 || coverage > 1) {
    throw new Error(`Clouds: coverage must be between 0 (clear) and 1 (overcast), got ${String(coverage)}.`)
  }

  if (!Number.isFinite(densityScale) || densityScale < 0) {
    throw new Error(`Clouds: densityScale must be 0 or more (1 is the default thickness), got ${String(densityScale)}.`)
  }

  if (!Number.isFinite(windMetersPerSecond)) {
    throw new Error(`Clouds: windMetersPerSecond must be a finite number of metres per second, got ${String(windMetersPerSecond)}.`)
  }

  if (!Number.isFinite(cloudSizeMeters) || cloudSizeMeters < 500) {
    throw new Error(`Clouds: cloudSizeMeters must be at least 500 (single clouds are a few kilometres), got ${String(cloudSizeMeters)}.`)
  }

  if (!Number.isFinite(weatherSizeMeters) || weatherSizeMeters < cloudSizeMeters) {
    throw new Error(
      `Clouds: weatherSizeMeters must be at least cloudSizeMeters (weather systems are hundreds of kilometres), got ${String(weatherSizeMeters)}.`,
    )
  }

  if (typeof state.windFollowsDate !== 'boolean') throw new Error(`Clouds: windFollowsDate must be true or false, got ${String(state.windFollowsDate)}.`)

  if (typeof state.shadows !== 'boolean') throw new Error(`Clouds: shadows must be true or false, got ${String(state.shadows)}.`)

  if (typeof state.overcast !== 'boolean') throw new Error(`Clouds: overcast must be true or false, got ${String(state.overcast)}.`)

  if (!Number.isInteger(seed) || seed < 0 || seed > MAXIMUM_SEED) {
    throw new Error(`Clouds: seed must be an integer from 0 to ${MAXIMUM_SEED}, got ${String(seed)}.`)
  }

  if (state.cloudType !== 'varied' && !(CLOUD_TYPES as readonly string[]).includes(state.cloudType)) {
    throw new Error(`Clouds: cloudType must be 'varied' or one of ${CLOUD_TYPES.map(type => `'${type}'`).join(', ')}, got ${String(state.cloudType)}.`)
  }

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
 * A global cloud layer, as a plugin: install it with `earth.addPlugin(clouds)` or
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
  /** 1 while `shadows` is on: the sun shadow is read only then. */
  protected readonly shadowsOn = uniform(1)
  /** The clouds' visibility in the last frame drawn, 0 to 1: frames are only asked for while they show. */
  protected lastVisibility = 1
  protected readonly coverage = uniform(DEFAULTS.coverage)
  /** The procedural weather's mean local coverage that covers `coverage` of the sky (`weatherCoverageMean`). */
  protected readonly weatherCoverage = uniform(weatherCoverageMean(DEFAULTS.coverage))
  protected readonly maximumOpticalDepth = uniform(CLOUD_MAXIMUM_OPTICAL_DEPTH)
  protected readonly weatherSizeKilometers = uniform(DEFAULTS.weatherSizeMeters / 1000)
  protected readonly cloudSizeKilometers = uniform(DEFAULTS.cloudSizeMeters / 1000)
  /** The clouds' heaping, 0 (stratus) to 1 (cumulus), when one type is set, and whether it varies over the globe instead (1). */
  protected readonly fixedHeaping = uniform(1)
  protected readonly heapingVaries = uniform(1)
  /** 1 for cirrus' streaks, 0 for the other types. */
  protected readonly streaks = uniform(0)
  protected readonly seedOffset = uniform(new Vector3())
  /** The wind's drift, as the cosine and sine of a turn about the polar axis. */
  protected readonly windCosine = uniform(1)
  protected readonly windSine = uniform(0)
  protected windAngleRadians = 0
  /** The earth's date at the last update, milliseconds since 1970 (NaN before the first): `windFollowsDate` drifts by its change. */
  protected lastDateMilliseconds = Number.NaN
  /** How far the wind carried the clouds by frame time since the date last changed, metres (`cloudDriftMeters`). */
  protected freeDriftMeters = 0
  /** Moves the finer octaves through the noise, so small clouds form and fade as they drift. */
  protected readonly evolution = uniform(0)
  /** The low-resolution pass's material while it compiles in the background, null once it is ready. */
  protected compilingMaterial: Material | null = null
  protected readonly sunDirection = uniform(new Vector3(0, 0, 1))
  /** At the `'ultra'` quality: true once the 3D noise is generated. */
  protected volumeNoiseReady = false
  /** How far from the camera the clouds are volumetric, kilometres: 0 until the noise is ready, and for a flat sheet. */
  protected readonly volumeRangeKilometers = uniform(0)
  /** The extinction of the densest cloud in the volume, per kilometre: its optical depth through the layer's thickness. */
  protected readonly volumeExtinction = uniform(1)
  /** `cloudPowderMean` for the density scale. */
  protected readonly powderMean = uniform(cloudPowderMean(1))
  /** Frames still to draw so that the clouds rebuilt from the frames before converge (at a resolution scale under 1). */
  protected settleFrames = 0
  /** The camera's position in the frame being drawn, ECEF metres: the clouds over it set the atmosphere's overcast. */
  protected readonly cameraPositionMeters = new Vector3()
  /** The atmosphere whose `sunOcclusion` and `overcastTopMeters` the clouds set while installed, with the earth's other layers. */
  protected overcastAtmosphere: Atmosphere | null = null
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
    const baseKilometers = state.altitudeMeters / 1000
    const thicknessKilometers = state.thicknessMeters / 1000

    setInverseRadii(this.inverseRadii.value, baseKilometers + thicknessKilometers / 2, 1)
    setInverseRadii(this.inverseSquaredRadii.value, baseKilometers + thicknessKilometers / 2, 2)
    setInverseRadii(this.inverseBaseRadii.value, baseKilometers, 1)
    setInverseRadii(this.inverseTopRadii.value, baseKilometers + thicknessKilometers, 1)
    this.thicknessKilometers.value = thicknessKilometers
    this.coverage.value = state.coverage
    this.weatherCoverage.value = weatherCoverageMean(state.coverage)
    this.maximumOpticalDepth.value = CLOUD_MAXIMUM_OPTICAL_DEPTH * typeDensityScale(state.densityScale, state.cloudType)
    this.volumeExtinction.value = this.maximumOpticalDepth.value / Math.max(thicknessKilometers, VOLUME_SMALLEST_THICKNESS_KILOMETERS)
    this.powderMean.value = cloudPowderMean(typeDensityScale(state.densityScale, state.cloudType))
    this.followVolumeRange()
    this.settleFrames = SETTLE_FRAMES
    this.weatherSizeKilometers.value = state.weatherSizeMeters / 1000
    this.cloudSizeKilometers.value = state.cloudSizeMeters / 1000
    this.heapingVaries.value = state.cloudType === 'varied' ? 1 : 0
    this.fixedHeaping.value = state.cloudType === 'varied' ? 1 : CLOUD_TYPE_HEAPING[state.cloudType]
    this.streaks.value = state.cloudType === 'cirrus' ? 1 : 0
    // Far apart in the noise for neighbouring seeds; small enough to keep float32 precision.
    const seed = state.seed

    this.seedOffset.value.set(fractional(seed * 0.618034) * 97, fractional(seed * 0.414214) * 89, fractional(seed * 0.732051) * 83)
    if (this.context !== null) this.followShadowSetting(this.context)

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

    this.volumeRangeKilometers.value = volumetric ? CLOUD_VOLUME_RANGE_METERS / 1000 : 0
  }

  /**
   * Registers the clouds' sun shadow the first time `shadows` is on, then turns it on or off with a uniform: registering
   * or removing it changes every lit shader and the frame's composite, which would compile again. Clouds that never cast
   * shadows register none, and cost the lit shaders nothing.
   */
  protected followShadowSetting(context: PluginContext): void {
    this.shadowsOn.value = this.stateValue.shadows ? 1 : 0
    if (this.stateValue.shadows) {
      this.removeShadow ??= context.registerSunShadow({
        name: this.name,
        transmittance: inputs => this.sunTransmittance(inputs),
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
    this.mapWeight.value = 0
    this.coverageTexture.value = PLACEHOLDER_TEXTURE
    if (map !== null && this.context !== null) this.loadCoverageMap(map, this.context)

    this.earth?.requestFrame()
  }

  /** Draws the frames the clouds rebuilt from the frames before need to settle on a change the camera did not make. */
  protected requestSettledFrames(): void {
    this.settleFrames = SETTLE_FRAMES
    this.earth?.requestFrame()
  }

  /**
   * Sets the atmosphere's overcast from the clouds over the camera: under them its sky, haze and skylight dim, and above
   * their top they clear. The cover is the coverage map's over the camera once loaded, else `coverage` (the procedural
   * weather's average cover). Passing null, or another atmosphere, puts the last one back as it was before.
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
    const sunOcclusion = cloudSunOcclusion(this.coverAboveCamera(coverage), typeDensityScale(densityScale, cloudType)) * this.morphVisibility * nearness
    const before = atmosphere.sunOcclusion

    joinOvercast(atmosphere, this, sunOcclusion, topMeters, metersAboveTop + topMeters)
    // Set before this frame's render, but a change (a jump, the map loading) asks for one more to settle on it.
    if (Math.abs(atmosphere.sunOcclusion - before) > 1e-3) this.earth?.requestFrame()
  }

  /** Registers the render pass at `passOrder`. */
  protected registerPass(context: PluginContext): void {
    this.removePass = context.registerRenderPass({ name: this.name, stage: 'radiance', order: this.passOrder, build: inputs => this.build(inputs) })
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

    const cameraHeight = getHeightAboveEllipsoidMeters(this.cameraPositionMeters)
    const distance = (layer: Clouds): number => Math.abs(cameraHeight - layer.layerMiddleMeters())
    const mine = distance(this)
    let nearer = 0
    let undecided = false

    for (const layer of layersOf(earth)) {
      if (layer === this) continue

      const theirs = distance(layer)

      if (theirs < mine || (theirs === mine && layer.name < this.name)) nearer++

      if (Math.abs(theirs - mine) < LAYER_ORDER_MARGIN_METERS && theirs !== mine) undecided = true
    }

    const order = CLOUD_PASS_ORDER - nearer

    // Near the middle between two layers the order holds, so a camera hovering there does not rebuild the pipeline each frame.
    if (order === this.passOrder || undecided) return

    this.passOrder = order
    this.removePass()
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

    if (map === null || this.mapWeight.value < 0.5) return coverage

    const position = this.cameraPositionMeters

    if (position.lengthSq() === 0) return coverage

    // As the shader reads the map: drifted by the wind since it loaded, at the geocentric latitude.
    const longitudeDegrees = ((Math.atan2(position.y, position.x) - (this.windAngleRadians - this.mapLoadAngleRadians)) * 180) / Math.PI
    const latitudeDegrees = (Math.asin(position.z / position.length()) * 180) / Math.PI
    const mapped = map.coverageAt(latitudeDegrees, longitudeDegrees)

    return mapped === null ? coverage : Math.min(Math.max(mapped + (coverage - 0.5) * 2, 0), 1)
  }

  /** Sets the coverage map's drift uniforms: the wind's angle since the map loaded. Call it when either angle changes. */
  protected updateMapWind(): void {
    this.mapWindCosine.value = Math.cos(this.windAngleRadians - this.mapLoadAngleRadians)
    this.mapWindSine.value = Math.sin(this.windAngleRadians - this.mapLoadAngleRadians)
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
    if (this.coverageMapValue !== null && this.mapWeight.value === 0 && !this.coverageMapFailed) this.loadCoverageMap(this.coverageMapValue, context)

    this.passOrder = CLOUD_PASS_ORDER
    // Throws on a name already taken (a second layer without its own `name`): before joining the earth's layers.
    this.registerPass(context)
    layersOf(earth).add(this)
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

    orderSkyLayers(earth)
    this.followShadowSetting(context)
    context.onUpdate(({ deltaSeconds, morph, camera }) => {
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
        this.windCosine.value = Math.cos(this.windAngleRadians)
        this.windSine.value = Math.sin(this.windAngleRadians)
        this.updateMapWind()
        // Signed by the time (the drift against the wind's direction), so the clouds unform as the date goes back. Kept within [0, EVOLUTION_PERIOD).
        const evolution = (this.evolution.value + (advanceMeters * Math.sign(windMetersPerSecond) * EVOLUTION_RATE) / cloudSizeMeters) % EVOLUTION_PERIOD

        this.evolution.value = evolution < 0 ? evolution + EVOLUTION_PERIOD : evolution
      }

      this.morphVisibility = 1 - morph
      this.shadowVisibility.value = this.morphVisibility
      const atmosphere = earth.atmosphere

      if (atmosphere !== null) {
        scratchSun.copy(atmosphere.sunDirectionECEF).normalize()
        if (!scratchSun.equals(this.sunDirection.value)) this.settleFrames = SETTLE_FRAMES

        this.sunDirection.value.copy(scratchSun)
      }

      camera.updateMatrixWorld()
      this.cameraPositionMeters.setFromMatrixPosition(camera.matrixWorld)
      this.followOvercast(this.stateValue.overcast ? atmosphere : null)
      this.followLayerOrder(context)
      const showing = this.morphVisibility > 0 && this.lastVisibility > 0 && this.stateValue.coverage > 0

      // Not before the first view has loaded: parsing and composing its tiles slows frames the clouds do not cost. (Tiles
      // loading later, as the camera moves, are counted: they may never stop while it does.)
      if (this.adaptiveQuality && showing && this.askedForFrame && earth.loaded && this.compilingMaterial === null) this.measureFrame(deltaSeconds)

      const settling = this.settleFrames > 0 && CLOUD_QUALITY_LEVELS[this.qualityValue].resolutionScale < 1

      this.drawingSettleFrame = settling
      if (this.settleFrames > 0) this.settleFrames--

      this.askedForFrame = showing && (windMetersPerSecond !== 0 || settling)

      return this.askedForFrame
    })
    context.onDispose(() => {
      this.followOvercast(null)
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

  /**
   * With `quality: 'auto'` at ultra, measures frames drawn with the volume within reach (the camera within
   * `CLOUD_VOLUME_RANGE_METERS` of the layer's top); after `CLOUD_FRAME_SAMPLES` of them, drops to high for good if they
   * were too slow (`framesTooSlow`), or stops measuring. Only frames the clouds asked for (wind, settling) count, as the
   * time since an earlier frame drawn on demand says nothing, and so do no pauses longer than
   * `MEASURED_FRAME_LONGEST_SECONDS` (a hidden tab), nor frames before the first view has loaded. A display or power saver capping
   * frames at 30 per second counts as slow: ultra could not hold 60 there either way.
   */
  protected measureFrame(deltaSeconds: number): void {
    if (this.qualityValue !== 'ultra' || this.volumeRangeKilometers.value === 0) return

    const { altitudeMeters, thicknessMeters } = this.stateValue

    if (getHeightAboveEllipsoidMeters(this.cameraPositionMeters) - altitudeMeters - thicknessMeters > CLOUD_VOLUME_RANGE_METERS) return

    if (!(deltaSeconds > 0 && deltaSeconds < MEASURED_FRAME_LONGEST_SECONDS)) return

    this.frameSamples.push(deltaSeconds)
    if (this.frameSamples.length < CLOUD_FRAME_SAMPLES) return

    const slow = framesTooSlow(this.frameSamples)
    const medianMilliseconds = [...this.frameSamples].sort((a, b) => a - b)[this.frameSamples.length >> 1]! * 1000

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
    const coverageMap = this.coverageMapValue === null ? 'none' : this.mapWeight.value > 0 ? 'loaded' : this.coverageMapFailed ? 'failed' : 'loading'
    const volume =
      CLOUD_QUALITY_LEVELS[this.qualityValue].volumetricSteps === 0
        ? 'off'
        : !this.volumeNoiseReady
          ? 'generating'
          : this.volumeRangeKilometers.value > 0
            ? 'on'
            : 'flat'

    return { ...this.stateValue, quality: this.qualityValue, coverageMap, volume }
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
    const lastMatrixWorld = new Matrix4()
    const follow = (frame: { renderId?: number; frameId?: number }): void => {
      const render = frame.renderId ?? frame.frameId

      if (render !== undefined && render === lastRender) return

      lastRender = render ?? null
      camera.updateMatrixWorld()
      // While the view changes, and a few frames after, the clouds rebuilt from the frames before are still converging. So
      // after any frame drawn for something else (the terrain in front of them changes as tiles load).
      if (!lastMatrixWorld.equals(camera.matrixWorld) || !this.drawingSettleFrame) {
        lastMatrixWorld.copy(camera.matrixWorld)
        this.settleFrames = SETTLE_FRAMES
      }

      const position = scratchPosition.setFromMatrixPosition(camera.matrixWorld)

      nodes.cameraKilometers.value.copy(position).divideScalar(1000)
      nodes.scaledOffset.value = scale(nodes.scaledCamera.value, position, this.inverseRadii.value)
      nodes.scaledOffsetBase.value = scale(nodes.scaledCameraBase.value, position, this.inverseBaseRadii.value)
      nodes.scaledOffsetTop.value = scale(nodes.scaledCameraTop.value, position, this.inverseTopRadii.value)
      // Fades within about a kilometre of the layer, above or below it, and inside it; volumetric clouds stay, to fly through.
      const height = getHeightAboveEllipsoidMeters(position)
      const { altitudeMeters, thicknessMeters } = this.stateValue
      const metersFromLayer = Math.max(altitudeMeters - height, height - altitudeMeters - thicknessMeters, 0)

      nodes.visibility.value = this.morphVisibility * (this.volumeRangeKilometers.value > 0 ? 1 : cloudNearFade(metersFromLayer))
      this.lastVisibility = nodes.visibility.value
    }

    for (const node of Object.values(nodes)) (node as UniformNode<'float', number>).onRenderUpdate(follow)

    return nodes
  }

  /** The render pass: the clouds over the stage's colour (the scene with its sky and haze). */
  protected build({ color, depth, camera, atmosphere, disposeOnRebuild }: RenderPassInputs): Node {
    const perspective = camera as PerspectiveCamera

    if (!perspective.isPerspectiveCamera) throw new Error('Clouds: only perspective cameras are supported.')

    const { projectionMatrixInverse, worldMatrix, near, far } = createScreenCameraNodes(camera)
    const view = this.createViewNodes(camera)
    const { cameraKilometers, scaledCamera, scaledOffset, visibility } = view
    // The projection's vertical scale: one over the tangent of half the field of view.
    const focal = uniform(1).onRenderUpdate(() => camera.projectionMatrix.elements[5])
    const alongRay = atmosphere?.createAerialPerspectiveAlongRay(camera) ?? null
    const { thicknessSteps, volumetricSteps, resolutionScale } = CLOUD_QUALITY_LEVELS[this.qualityValue]
    // Drawn at a lower resolution and rebuilt from the frames before: the rays and the steps move a little each frame.
    const temporal = resolutionScale < 1
    const frameOffset = uniform(new Vector2()).onFrameUpdate(
      ({ frameId }, self) => void (temporal ? cloudFrameOffset(frameId, self.value) : self.value.set(0, 0)),
    )
    const frameShare = uniform(0).onFrameUpdate(({ frameId }) => (temporal ? fractional((frameId % 64) * 0.618034) : 0))
    // Moved by a share each frame, so that the frames rebuilt together see different steps.
    const jitter = interleavedGradientNoise(frameShare)
    // At the ultra quality, the clouds near the camera are a volume, and the layer is only drawn beyond, where the volume
    // fades into it.
    const volumetric = volumetricSteps > 0
    const farStartKilometers = volumetric ? this.volumeRangeKilometers.mul(1 - CLOUD_VOLUME_FADE_SHARE) : float(0)
    const farJitter = volumetric ? jitter : null

    // The clouds alone, premultiplied: their light and their coverage.
    const clouds = Fn(() => {
      const rayCoordinates = temporal ? screenUV.add(frameOffset.div(screenSize)) : screenUV
      const viewDirection = screenViewDirection(rayCoordinates, projectionMatrixInverse).toConst()
      const direction = viewToWorldDirection(viewDirection, worldMatrix).toConst()
      const result = vec4(0).toVar()

      If(visibility.greaterThan(0).and(this.coverage.greaterThan(0)), () => {
        // At a lower resolution, the scene's depth is read where this pixel's ray goes: as given, it would be read by the
        // low-resolution pixel's coordinates, from the wrong place in the full-resolution depth.
        const depthTexture = depth as unknown as Partial<TextureNode>
        const sceneDepth = (temporal && typeof depthTexture.sample === 'function'
          ? depthTexture.sample(rayCoordinates).x
          : depth
        ).toConst() as unknown as Node<'float'>
        const viewZ = viewZFromDepth(sceneDepth, near, far)
        const sceneKilometers = select(isBackgroundDepth(sceneDepth), float(1e9), viewZ.div(viewDirection.z).div(1000)).toConst()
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
            // At the ultra quality, the far layer takes over from the volume pixel by pixel across the fade band, so a cloud it
            // finds there never hides the clouds behind it from the pixels where the volume still counts.
            const inFront = volumetric
              ? distanceKilometers.lessThan(sceneKilometers).and(this.farWeight(distanceKilometers).greaterThan(farJitter!))
              : distanceKilometers.lessThan(sceneKilometers)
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
              const thicknessPixels = this.thicknessKilometers
                .mul(sqrt(float(1).sub(incidence.mul(incidence))))
                .div(incidence)
                .div(footprintKilometers)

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
            this.marchThickness(view, direction, farStartKilometers, farJitter, sceneKilometers, pixelPerKilometer, marchPixels, thicknessSteps, hit)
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

          result.assign(vec4(hazed, alpha))
        })
        if (volumetric) {
          // The volume in front of the far layer: its light, and the share of what is behind it that it lets through.
          const volume: CloudVolume = { radiance: vec3(0).toVar(), transmittance: float(1).toVar(), distanceKilometers: float(0).toVar() }

          If(this.volumeRangeKilometers.greaterThan(0), () => {
            const slab = this.slabSegment(view, direction)

            If(slab.hits, () => {
              this.marchVolume(view, direction, slab.enter, min(slab.leave, sceneKilometers), pixelPerKilometer, atmosphere, volumetricSteps, jitter, volume)
            })
          })
          If(volume.transmittance.lessThan(1), () => {
            const volumeAlpha = float(1).sub(volume.transmittance).mul(visibility).toConst()
            const hazed = volume.radiance.mul(visibility).toVar()

            if (alongRay !== null) {
              const air = alongRay(volume.distanceKilometers.mul(1000), direction)

              hazed.assign(hazed.mul(air.transmittance).add(air.radiance.mul(volumeAlpha)))
            }

            result.assign(vec4(result.rgb.mul(float(1).sub(volumeAlpha)).add(hazed), result.a.add(volumeAlpha.mul(float(1).sub(result.a)))))
          })
        }
      })

      return result
    })()

    let layer: Node<'vec4'>
    // 1 once this build's pass has compiled (it compiles in the background), 0 before: one per build, so that an output
    // still showing an earlier build keeps its clouds while this one compiles.
    const layerShown = uniform(1)

    if (temporal) {
      const lowResolution = rtt(clouds, null, null, { resolutionScale, type: HalfFloatType })

      disposeOnRebuild(lowResolution as unknown as { dispose(): void })
      // The clouds' shader is the largest of the frame (seconds for the driver to compile, tens on WebGL 2): it compiles
      // in the background, and the layer stays clear until it is ready instead of freezing the frame. Reads three r187's
      // RTTNode `_quadMesh`.
      const quad = (lowResolution as unknown as { _quadMesh?: { material?: Material } })._quadMesh

      if (quad?.material !== undefined) {
        const material = quad.material

        this.compilingMaterial = material
        layerShown.value = 0
        compileInBackground(material, {
          onReady: () => {
            layerShown.value = 1
            if (this.compilingMaterial !== material) return

            this.compilingMaterial = null
            this.requestSettledFrames()
          },
        })
      }

      // Reprojected at the layer's mid-height shell, where most of the clouds' light comes from. The volume's clouds are
      // nearer: a little past where the ray enters the layer (inside it, a little ahead of the camera), within its range.
      const reprojectionDistance = (direction: Node<'vec3'>): Node<'float'> => {
        const sheet = shellCrossing(scaledCamera, scaledOffset, direction.mul(this.inverseRadii))
        const sheetKilometers = select(scaledOffset.greaterThan(0), sheet.near, sheet.far)
        const distanceKilometers = select(sheet.hits.and(sheetKilometers.greaterThan(0)), max(sheetKilometers, 1), float(1e5)).toVar()

        if (volumetric) {
          const slab = this.slabSegment(view, direction)

          If(this.volumeRangeKilometers.greaterThan(0).and(slab.hits).and(slab.enter.lessThan(this.volumeRangeKilometers)), () => {
            distanceKilometers.assign(min(distanceKilometers, max(slab.enter, 0).add(VOLUME_REPROJECTION_DEPTH_KILOMETERS)))
          })
        }

        return distanceKilometers as unknown as Node<'float'>
      }
      const rebuilt = new CloudTemporalNode(lowResolution as unknown as TextureNode, camera, frameOffset as unknown as Node<'vec2'>, reprojectionDistance)

      disposeOnRebuild(rebuilt)
      layer = rebuilt as unknown as Node<'vec4'>
    } else {
      layer = clouds as unknown as Node<'vec4'>
      this.compilingMaterial = null
    }

    return Fn(() => {
      // Until the low-resolution pass has compiled its target holds the renderer's clear colour, not clouds.
      const cloud = vec4(layer).mul(layerShown).toVar()

      if (temporal) {
        // The low-resolution clouds spill a pixel over the edges of terrain in front of them: none in front of the layer.
        const viewDirection = screenViewDirection(screenUV, projectionMatrixInverse).toConst()
        const direction = viewToWorldDirection(viewDirection, worldMatrix).toConst()

        If(isBackgroundDepth(depth).not(), () => {
          const viewZ = viewZFromDepth(depth, near, far)
          const sceneKilometers = viewZ.div(viewDirection.z).div(1000)
          const slab = this.slabSegment(view, direction)

          If(slab.hits.not().or(sceneKilometers.lessThan(slab.enter)), () => {
            cloud.assign(vec4(0))
          })
        })
      }

      return vec4(color.rgb.mul(float(1).sub(cloud.a)).add(cloud.rgb), color.a.add(cloud.a.mul(float(1).sub(color.a))))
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
    startKilometers: Node<'float'>,
    farJitter: Node<'float'> | null,
    sceneKilometers: Node<'float'>,
    pixelPerKilometer: Node<'float'>,
    thicknessPixels: Node<'float'>,
    maximumSteps: number,
    hit: CloudHit,
  ): void {
    const { cameraKilometers } = view
    const belowBase = view.scaledOffsetBase.lessThan(0)
    const slab = this.slabSegment(view, direction)
    const enter = max(slab.enter, startKilometers).toConst()
    const leave = min(slab.leave, sceneKilometers).toConst()

    If(slab.hits.and(leave.greaterThan(enter)).and(leave.greaterThan(0)), () => {
      const steps = clamp(ceil(thicknessPixels.div(3)), 3, maximumSteps).toConst()
      const stepKilometers = leave.sub(enter).div(steps).toConst()
      const heapingAlong = this.heapingAlongRay(cameraKilometers, direction, max(enter, 0), max(leave, 0), pixelPerKilometer)
      const hitDistance = float(-1).toVar()
      const hitDensity = float(0).toVar()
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
        // The search reads only the clouds' coarse octaves (the fine ones, a fifth of their amplitude, are read once at the
        // hit), under the weather read at the step. Detail finer than a step would only alias between neighbouring pixels: it
        // is left out (the clouds' edges widen instead), so long steps towards the horizon draw smooth, softer clouds.
        const footprintKilometers = max(distanceKilometers.mul(pixelPerKilometer), stepKilometers.div(SMALLEST_OCTAVE_PIXELS))
        const drifted = this.driftedPoint(point)
        const density = this.cloudField(drifted, this.localCoverage(point, drifted, footprintKilometers), footprintKilometers, MARCH_SEARCH_OCTAVES).toConst()
        // How far above the cloud's top the step is: inside it when not positive.
        const gap = heightKilometers.sub(density.mul(this.thicknessKilometers).mul(heapedTop(heapingAlong(distanceKilometers)))).toConst()
        // At the ultra quality, in the fade band, only the pixels where the far layer has taken over from the volume see it.
        const counts =
          farJitter === null
            ? density.greaterThan(MARCH_SMALLEST_DENSITY)
            : density.greaterThan(MARCH_SMALLEST_DENSITY).and(this.farWeight(distanceKilometers).greaterThan(farJitter))

        If(gap.lessThanEqual(0).and(counts), () => {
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
          Break()
        })
        previousGap.assign(gap)
        previousDistance.assign(distanceKilometers)
        previousDensity.assign(density)
      })
      If(hitDistance.greaterThanEqual(0), () => {
        const point = cameraKilometers.add(direction.mul(hitDistance)).toConst()
        const up = point.mul(this.inverseSquaredRadii).normalize()
        // The cloud's density with all its octaves, once: as the sheet draws it, so the two meet without a seam.
        const density = max(
          this.density(point, max(hitDistance.mul(pixelPerKilometer), stepKilometers.div(SMALLEST_OCTAVE_PIXELS))),
          hitDensity.mul(MARCH_SEARCH_DENSITY_FLOOR),
        ).toConst()

        hit.distanceKilometers.assign(hitDistance)
        hit.point.assign(point)
        hit.opticalDepth.assign(density.mul(this.maximumOpticalDepth))
        hit.viewOpticalDepth.assign(hit.opticalDepth.div(max(abs(dot(direction, up)), 0.02)))
        hit.fromAbove.assign(select(belowBase, float(0), saturate(density.mul(DOME_TOP_LIGHT_GAIN))))
      })
    })
  }

  /**
   * The weather's coverage along a pixel's ray from `start` to `end` (kilometres, `end` past `start`), read at both ends
   * and halfway and mixed between: its finest octave is about 60 km, so it changes little over a ray through the layer,
   * and reading it at every step would cost five octaves of noise each.
   */
  protected weatherAlongRay(
    cameraKilometers: Node<'vec3'>,
    direction: Node<'vec3'>,
    start: Node<'float'>,
    end: Node<'float'>,
    pixelPerKilometer: Node<'float'>,
  ): (distanceKilometers: Node<'float'>) => Node<'float'> {
    return this.alongRay(cameraKilometers, direction, start, end, pixelPerKilometer, (point, drifted, footprintKilometers) =>
      this.localCoverage(point, drifted, footprintKilometers),
    )
  }

  /**
   * The clouds' heaping (`heaping`) along a pixel's ray, read as `weatherAlongRay` reads the coverage: it changes over
   * regions hundreds of kilometres across.
   */
  protected heapingAlongRay(
    cameraKilometers: Node<'vec3'>,
    direction: Node<'vec3'>,
    start: Node<'float'>,
    end: Node<'float'>,
    pixelPerKilometer: Node<'float'>,
  ): (distanceKilometers: Node<'float'>) => Node<'float'> {
    return this.alongRay(cameraKilometers, direction, start, end, pixelPerKilometer, (_point, drifted, footprintKilometers) =>
      this.heaping(drifted, footprintKilometers),
    )
  }

  /** A field that changes slowly over the globe along a ray from `start` to `end`: read at both ends and halfway, and mixed between. */
  protected alongRay(
    cameraKilometers: Node<'vec3'>,
    direction: Node<'vec3'>,
    start: Node<'float'>,
    end: Node<'float'>,
    pixelPerKilometer: Node<'float'>,
    sample: (point: Node<'vec3'>, drifted: Node<'vec3'>, footprintKilometers: Node<'float'>) => Node<'float'>,
  ): (distanceKilometers: Node<'float'>) => Node<'float'> {
    const sampleAt = (distanceKilometers: Node<'float'>): Node<'float'> => {
      const point = cameraKilometers.add(direction.mul(distanceKilometers)).toConst()

      return sample(point, this.driftedPoint(point), distanceKilometers.mul(pixelPerKilometer)).toConst() as unknown as Node<'float'>
    }
    // The three reads in a loop in the shader rather than three copies: shader compilers inline every noise call, and
    // each read is a fractal noise or two.
    const first = float(0).toVar()
    const middle = float(0).toVar()
    const last = float(0).toVar()
    const halfway = start.add(end).mul(0.5).toConst()

    Loop(loopBound(3), ({ i }) => {
      // A constant before the reads: their own noise loops count with an `i` of their own, which would shadow this one.
      const distanceKilometers = select(i.equal(0), start, select(i.equal(1), halfway, end)).toConst() as unknown as Node<'float'>
      const value = sampleAt(distanceKilometers).toConst()

      If(i.equal(0), () => {
        first.assign(value)
      })
        .ElseIf(i.equal(1), () => {
          middle.assign(value)
        })
        .Else(() => {
          last.assign(value)
        })
    })
    const inverseLength = float(1)
      .div(max(end.sub(start), 1e-6))
      .toConst()

    return distanceKilometers => {
      // 0 to 2 along the ray: the first half mixes the first two reads, the second half the last two.
      const along = saturate(distanceKilometers.sub(start).mul(inverseLength)).mul(2).toConst()

      return select(along.lessThan(1), mix(first, middle, along), mix(middle, last, along.sub(1))) as unknown as Node<'float'>
    }
  }

  /**
   * How heaped the clouds are over a drifted point, 0 (stratus) to 1 (cumulus), stratocumulus at a half: the set
   * `cloudType`, or with `'varied'` two octaves of noise over regions about half `weatherSizeMeters` across.
   */
  protected heaping(drifted: Node<'vec3'>, footprintKilometers: Node<'float'>): Node<'float'> {
    const heaping = float(0).toVar()

    heaping.assign(this.fixedHeaping)
    // Free with a set type: the noise is read only when the type varies.
    If(this.heapingVaries.greaterThan(0.5), () => {
      const sizeKilometers = this.weatherSizeKilometers.mul(HEAPING_REGION_SHARE).toConst()
      const noise = this.fractalNoise(drifted.div(sizeKilometers).add(this.seedOffset.zyx), sizeKilometers, footprintKilometers, 2, 300, 0, 0.5)

      heaping.assign(saturate(noise.value.sub(0.5).mul(HEAPING_CONTRAST).add(0.5)))
    })

    return heaping as unknown as Node<'float'>
  }

  /**
   * Where a pixel's ray runs through the layer, from its base to its top, kilometres from the camera: `enter` (0 inside
   * it) and `leave` (where it leaves through the top, or through the base looking down onto it), when it `hits` the top
   * at all. The scene is not counted.
   */
  protected slabSegment(view: CloudViewNodes, direction: Node<'vec3'>): { hits: Node<'bool'>; enter: Node<'float'>; leave: Node<'float'> } {
    const { scaledCameraBase, scaledOffsetBase, scaledCameraTop, scaledOffsetTop } = view
    const base = shellCrossing(scaledCameraBase, scaledOffsetBase, direction.mul(this.inverseBaseRadii))
    const top = shellCrossing(scaledCameraTop, scaledOffsetTop, direction.mul(this.inverseTopRadii))
    const aboveTop = scaledOffsetTop.greaterThan(0)
    const belowBase = scaledOffsetBase.lessThan(0)
    // Looking down onto the base from above it, the ray leaves the layer there; otherwise through the top.
    const meetsBase = base.hits.and(base.near.greaterThan(0)).and(belowBase.not())

    return {
      hits: top.hits,
      enter: select(aboveTop, top.near, select(belowBase, base.far, float(0))).toConst() as unknown as Node<'float'>,
      leave: select(meetsBase, base.near, top.far).toConst() as unknown as Node<'float'>,
    }
  }

  /**
   * At the `'ultra'` quality, how much the far layer counts at `distanceKilometers` from the camera: 0 within the volume,
   * rising to 1 over its last `CLOUD_VOLUME_FADE_SHARE`; the volume counts the rest.
   */
  protected farWeight(distanceKilometers: Node<'float'>): Node<'float'> {
    const range = this.volumeRangeKilometers
    const share = saturate(distanceKilometers.sub(range.mul(1 - CLOUD_VOLUME_FADE_SHARE)).div(range.mul(CLOUD_VOLUME_FADE_SHARE).add(1e-3)))

    return share.mul(share).mul(float(3).sub(share.mul(2))) as unknown as Node<'float'>
  }

  /**
   * The volumetric clouds along a pixel's ray from `enter` to `leave` (kilometres, within the volume's range), at the
   * `'ultra'` quality: steps that lengthen with the distance, each reading the clouds' density in 3D, the layer's own
   * clouds (the same weather and the same coarse noise, so the volume and the far layer draw the same clouds) setting the
   * cover and height of single clouds that the 3D noise forms. Each step is lit by the sun and the Moon through the cloud
   * above it, with the light scattered many times approximated in octaves, by the sky and by the ground; it writes the light gathered,
   * the share let through and its mean distance to `volume`.
   */
  protected marchVolume(
    view: CloudViewNodes,
    direction: Node<'vec3'>,
    enter: Node<'float'>,
    leave: Node<'float'>,
    pixelPerKilometer: Node<'float'>,
    atmosphere: Atmosphere | null,
    maximumSteps: number,
    jitter: Node<'float'>,
    volume: CloudVolume,
  ): void {
    const { cameraKilometers } = view
    // A ray going away from the layer still meets its shells behind the camera: only ahead counts.
    const start = max(enter, 0).toConst()
    const end = min(leave, this.volumeRangeKilometers).toConst()

    If(end.greaterThan(start), () => {
      const textures = cloudNoiseTextures()
      const coverageAlong = this.weatherAlongRay(cameraKilometers, direction, start, end, pixelPerKilometer)
      const heapingAlong = this.heapingAlongRay(cameraKilometers, direction, start, end, pixelPerKilometer)
      const halfway = start.add(end).mul(0.5).toConst()
      // The light at the ray's middle, at mid-height: the same over the volume.
      const middle = cameraKilometers.add(direction.mul(halfway)).toConst()
      const up = middle.mul(this.inverseSquaredRadii).normalize().toConst()
      let moon: Node<'vec3'>, moonDirection: Node<'vec3'>, sky: Node<'vec3'>, sun: Node<'vec3'>, sunDirection: Node<'vec3'>

      if (atmosphere !== null) {
        ;({ sun, sky, moon } = atmosphere.getSunAndSkyIlluminanceNode(middle, up, { overcast: false }))
        sunDirection = this.sunDirection
        moonDirection = atmosphere.context.nightSky.moonDirection
      } else {
        // Without an atmosphere, white light from overhead, as on a map.
        sun = vec3(UNLIT_VOLUME_SUN)
        sky = vec3(UNLIT_VOLUME_SKY)
        moon = vec3(0)
        sunDirection = up
        moonDirection = up
      }

      // Whether the sun and the Moon light the clouds at all (the same over the screen, so the branches cost nothing).
      const sunLit = dot(sun, vec3(1)).greaterThan(0).toConst()
      const moonLit = dot(moon, vec3(1)).greaterThan(0).toConst()
      const sunCosine = max(dot(up, sunDirection), VOLUME_LOWEST_LIGHT_COSINE).toConst()
      const moonCosine = max(dot(up, moonDirection), VOLUME_LOWEST_LIGHT_COSINE).toConst()
      const sunScatteringCosine = dot(direction, sunDirection).toConst()
      const moonScatteringCosine = dot(direction, moonDirection).toConst()
      // Each octave of the light scattered many times: a weaker share, through a thinner cloud, less forward.
      const sunPhases = MULTIPLE_SCATTERING_OCTAVES.map(({ asymmetryScale }) => dualLobePhase(sunScatteringCosine, asymmetryScale).toConst())
      const moonPhases = MULTIPLE_SCATTERING_OCTAVES.map(({ asymmetryScale }) => dualLobePhase(moonScatteringCosine, asymmetryScale).toConst())
      const scattered = (opticalDepth: Node<'float'>, phases: Node<'float'>[]): Node<'float'> => {
        let sum: Node<'float'> = float(0)

        MULTIPLE_SCATTERING_OCTAVES.forEach(({ share, depthScale }, index) => {
          sum = sum.add(exp(opticalDepth.mul(-depthScale)).mul(phases[index]!.mul(share))) as unknown as Node<'float'>
        })

        // The orders past the octaves, together: about isotropic, and deep into the cloud.
        return sum.add(exp(opticalDepth.mul(-REMAINING_SCATTERING_DEPTH_SCALE)).mul(REMAINING_SCATTERING_SHARE / (4 * Math.PI))) as unknown as Node<'float'>
      }

      // The steps spread over the ray, shorter near the camera: at a share u of the ray, the distance is
      // start + length (a u + (1 - a) u²), and a step there is length (a + 2 (1 - a) u) / steps. Each pixel offsets them by its
      // own share of a step, so their banding becomes a fine, even grain. A short ray (up or down through the layer) takes
      // fewer steps, about one per `VOLUME_SHORTEST_STEP_KILOMETERS`.
      const length = end.sub(start).toConst()
      const steps = clamp(ceil(length.div(VOLUME_SHORTEST_STEP_KILOMETERS)), Math.min(VOLUME_FEWEST_STEPS, maximumSteps), maximumSteps).toConst()
      const shareStep = float(1).div(steps).toConst()
      const nearShare = VOLUME_NEAR_STEP_SHARE
      // The light's direction in the drifted noise, and how fast a path towards it climbs through the layer, per kilometre.
      const sunDrifted = this.driftedPoint(sunDirection).toConst()
      const sunRise = dot(up, sunDirection).div(this.thicknessKilometers).toConst()
      // The clouds' density at a point of the noise, at a height in the layer, before erosion (Schneider 2015, 2017): the
      // layer's own clouds set how much of the sky the 3D shape noise covers here and how high it may rise, and single
      // cumulus heads come out of the noise where it beats that coverage. Under a height profile that is flat at the base
      // and narrows towards the top, only the noise's strongest lumps reach up: towers with rounded heads, not domes.
      // Stratus flattens it all: a profile that narrows only near its top, and the shape noise pressed towards its high
      // values, so the layer fills in as a sheet with soft swells.
      const cloudAt = (noisePoint: Node<'vec3'>, height: Node<'float'>, envelope: CloudEnvelope): Node<'float'> => {
        const narrowing = mix(float(STRATUS_TOP_NARROWING), float(VOLUME_TOP_NARROWING), envelope.lumpiness)
        const profile = saturate(height.div(VOLUME_BASE_SOFTNESS)).mul(float(1).sub(smoothstep(envelope.top.mul(narrowing), envelope.top, height)))
        const noise = texture3D(textures.shape, noisePoint.div(VOLUME_SHAPE_TILE_KILOMETERS).add(vec3(0, 0, this.evolution.mul(0.5)))).level(float(0)).r
        const shape = mix(noise.mul(1 - STRATUS_SHAPE_FLOOR).add(STRATUS_SHAPE_FLOOR), noise, envelope.lumpiness)

        return saturate(shape.mul(profile).sub(float(1).sub(envelope.coverage)).mul(VOLUME_DENSITY_CONTRAST)) as unknown as Node<'float'>
      }
      const transmittance = float(1).toVar()
      const radiance = vec3(0).toVar()
      const weightedDistance = float(0).toVar()
      const weights = float(0).toVar()
      // Through clear air the march strides `VOLUME_CLEAR_STRIDE` steps at a time (on the same lattice of steps). A stride
      // that lands in a cloud steps back and walks into it step by step, and `VOLUME_CLEAR_STEPS_BEFORE_STRIDE` clear steps
      // in a row start striding again. Each stride still reads the clouds' columns, but a third as often in the gaps.
      // A stride never jumps past the ray's last step: a thin cloud at the end of the ray (a flat layer's clouds, looking
      // down onto them) would be skipped there for some step counts and not others, as rings around the camera.
      const index = float(0).toVar()
      const share = jitter.mul(shareStep).toVar()
      const stride = float(1).toVar()
      // The steps the march took to reach this sample: a sample reached by a stride is only a probe.
      const advance = float(1).toVar()
      const clearSteps = float(0).toVar()

      Loop(maximumSteps + VOLUME_STEP_BACK_BUDGET, () => {
        If(transmittance.lessThan(VOLUME_OPAQUE_TRANSMITTANCE).or(index.greaterThanEqual(steps)), () => {
          Break()
        })
        const distance = start.add(length.mul(share.mul(nearShare).add(share.mul(share).mul(1 - nearShare)))).toConst()
        const step = length
          .mul(share.mul(2 * (1 - nearShare)).add(nearShare))
          .mul(shareStep)
          .toConst()
        const point = cameraKilometers.add(direction.mul(distance)).toConst()
        const radius = point.length()
        const height = radius
          .sub(radius.div(point.mul(this.inverseBaseRadii).length()))
          .div(this.thicknessKilometers)
          .toConst()
        const drifted = this.driftedPoint(point).toConst()
        const footprintKilometers = max(distance.mul(pixelPerKilometer), step.div(SMALLEST_OCTAVE_PIXELS)).toConst()
        // The layer's clouds here (`volumeEnvelope`), only read in the layer.
        const envelope: CloudEnvelope = {
          coverage: float(0).toVar(),
          top: float(0).toVar(),
          heaping: float(0).toVar(),
          lumpiness: float(0).toVar(),
        } as unknown as CloudEnvelope
        const inColumn = float(0).toVar()

        If(height.greaterThan(0).and(height.lessThan(1)), () => {
          const coverage = coverageAlong(distance)
          // The layer's clouds here: how much of the sky the 3D noise covers, and how high it may rise.
          const here = this.volumeEnvelope(drifted, coverage, heapingAlong(distance).toConst() as unknown as Node<'float'>, footprintKilometers)

          envelope.coverage.assign(here.coverage)
          envelope.top.assign(here.top)
          envelope.heaping.assign(here.heaping)
          envelope.lumpiness.assign(here.lumpiness)
          inColumn.assign(select(here.coverage.greaterThan(VOLUME_SMALLEST_COVERAGE).and(here.top.greaterThan(height)), float(1), float(0)))
        })
        If(inColumn.greaterThan(0).and(advance.greaterThan(1)), () => {
          // A stride landed in a cloud: back to the step after the last clear one (never sampled yet), and on step by step
          // from there, so this sample is read again, and counted, one step at a time.
          index.subAssign(advance.sub(1))
          share.assign(index.add(jitter).mul(shareStep))
          advance.assign(1)
          stride.assign(1)
          clearSteps.assign(0)
        }).Else(() => {
          If(inColumn.greaterThan(0), () => {
            clearSteps.assign(0)
          }).Else(() => {
            clearSteps.addAssign(1)
            If(clearSteps.greaterThanEqual(VOLUME_CLEAR_STEPS_BEFORE_STRIDE), () => {
              stride.assign(VOLUME_CLEAR_STRIDE)
            })
          })
          advance.assign(max(min(stride, steps.sub(1).sub(index)), 1))
          index.addAssign(advance)
          share.assign(index.add(jitter).mul(shareStep))
          If(inColumn.greaterThan(0), () => {
            // Flatter clouds rise a share of the thickness only, as dense: the layer's optical depth, as the far layer draws it, packed into their height.
            const columnExtinction = this.volumeExtinction.div(heapedTop(envelope.heaping)).toConst()
            const noisePoint = drifted.add(this.seedOffset.zxy.mul(VOLUME_SHAPE_TILE_KILOMETERS)).toConst()
            const lumps = cloudAt(noisePoint, height, envelope).toConst()

            If(lumps.greaterThan(0), () => {
              const noise = texture3D(textures.detail, noisePoint.div(VOLUME_DETAIL_TILE_KILOMETERS).add(vec3(0, this.evolution, 0))).level(float(0)).r
              // Wisps at the base, billows above (Schneider 2015): the detail noise eats the base as it is, the top inverted.
              const detail = mix(noise, float(1).sub(noise), saturate(height.div(envelope.top).mul(VOLUME_BILLOW_RISE)))
              // Detail finer than the pixel or the step would only shimmer: it fades out.
              const erosion = detail
                .mul(mix(float(VOLUME_DETAIL_EROSION * STRATUS_EROSION_SHARE), float(VOLUME_DETAIL_EROSION), envelope.lumpiness))
                .mul(
                  saturate(
                    float(VOLUME_DETAIL_TILE_KILOMETERS * 0.15)
                      .div(footprintKilometers)
                      .sub(1),
                  ),
                )
                .toConst()
              const density = saturate(lumps.sub(erosion).div(float(1).sub(erosion)))
              const extinction = density
                .mul(columnExtinction)
                .mul(float(1).sub(this.farWeight(distance)))
                .toConst()

              If(extinction.greaterThan(0), () => {
                const stepTransmittance = exp(extinction.mul(step).negate()).toConst()
                // Each step's share of the light, integrated over the step: exact for a constant density.
                const absorbed = transmittance.mul(float(1).sub(stepTransmittance)).toConst()
                // The cloud between the point and the sun: a few steps towards it through the lumps (under the same envelope:
                // its coarse noise barely changes over them), then the rest of the way to the top, at the clouds' mean density.
                // Skipped by night and for steps too faint to show; each step stops once the cloud in between is opaque.
                const sunDepth = float(0).toVar()
                // Far away, where a pixel spans more than the lumps' self-shadowing shows, fewer steps over the same reach.
                const marchTowardsSun = (lightSteps: number): void => {
                  for (let index = 0; index < lightSteps; index++) {
                    const near = VOLUME_LIGHT_MARCH_KILOMETERS * (index / lightSteps) ** 2
                    const far = VOLUME_LIGHT_MARCH_KILOMETERS * ((index + 1) / lightSteps) ** 2
                    const middleKilometers = (near + far) / 2
                    const lightHeight = height.add(sunRise.mul(middleKilometers)).toConst()

                    If(
                      lightHeight
                        .greaterThan(0)
                        .and(lightHeight.lessThan(envelope.top))
                        .and(sunDepth.mul(columnExtinction).lessThan(VOLUME_OPAQUE_LIGHT_DEPTH)),
                      () => {
                        sunDepth.addAssign(cloudAt(noisePoint.add(sunDrifted.mul(middleKilometers)), lightHeight, envelope).mul(far - near))
                      },
                    )
                  }
                }

                If(sunLit.and(absorbed.greaterThan(VOLUME_FAINTEST_STEP)), () => {
                  If(distance.greaterThan(VOLUME_FULL_LIGHT_MARCH_KILOMETERS), () => marchTowardsSun(FAR_LIGHT_STEPS)).Else(() => marchTowardsSun(LIGHT_STEPS))
                })
                sunDepth.mulAssign(columnExtinction)
                const aboveKilometers = envelope.top.sub(height).mul(this.thicknessKilometers)
                // Past the steps, the clouds' mean density under their cover: a low light crosses the gaps between them.
                const meanExtinction = columnExtinction.mul(envelope.coverage.mul(envelope.coverage).mul(VOLUME_MEAN_DENSITY))
                // The whole path at the mean density, on top of the steps (TSL builds the march's branch after this line, so
                // the steps' reach was never subtracted: kept so the clouds look as they did).
                const rest = min(aboveKilometers.div(sunCosine), VOLUME_LONGEST_LIGHT_PATH_KILOMETERS)

                sunDepth.addAssign(rest.mul(meanExtinction))
                const moonDepth = min(aboveKilometers.div(moonCosine), VOLUME_LONGEST_LIGHT_PATH_KILOMETERS).mul(meanExtinction)
                // The sky lights the tops more than the bases, and less deep inside the cloud.
                const skyShare = mix(float(VOLUME_BASE_SKY_SHARE), float(1), saturate(height.div(envelope.top))).mul(
                  exp(aboveKilometers.mul(meanExtinction).mul(-VOLUME_SKY_DEPTH_SCALE)),
                )
                // Beer-powder, after Schneider 2015: a cloud's thin edges have had little light scattered into them yet, so
                // its creases and rims turned from the light read darker; seen towards the light, the forward lobe hides it.
                // From the local density alone (not faded with the far layer, and the same at any thickness), and divided by
                // its mean over a cloud's rounded top, so it only moves light from the edges to the cores: a thick cloud seen
                // from above still reflects as the flat layer does.
                const powder = float(1)
                  .sub(exp(density.mul(-VOLUME_POWDER_DENSITY_SCALE)))
                  .div(this.powderMean)
                  .toConst()
                const powderFor = (scatteringCosine: Node<'float'>): Node<'float'> =>
                  mix(float(1), powder, saturate(scatteringCosine.mul(-0.5).add(0.5))) as unknown as Node<'float'>
                // The ground lights the bases from below with the sun and sky it reflects (Hillaire 2016), dimmed by the cloud
                // under the point: what keeps a thick cloud's base grey rather than the sky's blue.
                const groundShare = exp(height.mul(this.thicknessKilometers).mul(meanExtinction).mul(-VOLUME_SKY_DEPTH_SCALE)).mul(
                  VOLUME_GROUND_ALBEDO / Math.PI,
                )
                const inScattered = sun
                  .mul(scattered(sunDepth, sunPhases).mul(powderFor(sunScatteringCosine)))
                  .add(sky.mul(skyShare.mul(1 / Math.PI)))
                  .add(
                    sun
                      .mul(max(dot(up, sunDirection), 0))
                      .add(sky)
                      .mul(groundShare),
                  )
                  .toVar()

                If(moonLit, () => {
                  inScattered.addAssign(moon.mul(scattered(moonDepth, moonPhases).mul(powderFor(moonScatteringCosine))))
                })
                inScattered.mulAssign(CLOUD_ALBEDO)
                radiance.addAssign(inScattered.mul(absorbed))
                weightedDistance.addAssign(distance.mul(absorbed))
                weights.addAssign(absorbed)
                transmittance.mulAssign(stepTransmittance)
              })
            })
          })
        })
      })
      volume.radiance.assign(radiance)
      volume.transmittance.assign(transmittance)
      volume.distanceKilometers.assign(weightedDistance.div(max(weights, 1e-6)))
    })
  }

  /**
   * The clouds along a ray from any point, as the sky layer that materials reflecting the sky read
   * (`earth.skyLayers.radiance`, a sea's reflection): their light premultiplied by their coverage (rgb) and the share of
   * the sky behind them they let through (a), to compose as `sky * a + rgb`. The flat layer's shading at one point of the
   * mid-height shell (its base from beneath, its top from above), with the drawn clouds' coverage, wind and light, hazed
   * by the air between the point and the clouds: a few noise reads, cheap enough per pixel. Call it from a material drawn
   * with the scene's camera, near which the point lies. Rays into the ground see none. Detail is kept to about 1/250 of the
   * distance, as a reflection blurs it anyway.
   */
  reflectionRadiance({ positionKilometers, direction }: SkyLayerInputs): Node<'vec4'> {
    const atmosphere = this.earth?.atmosphere ?? null

    // The air is measured from the point, with the rendered camera's turn into the atmosphere's frame (within a fraction
    // of a degree for a point in its view).
    // One set for every material that reflects the clouds, per atmosphere: each set updates on every render.
    if (atmosphere !== null && this.reflectionCamera?.atmosphere !== atmosphere) {
      this.reflectionCamera = { atmosphere, nodes: atmosphere.context.createCameraNodes() }
    }

    const cameraNodes = atmosphere === null ? null : this.reflectionCamera!.nodes

    return Fn(() => {
      const result = vec4(0, 0, 0, 1).toVar()

      If(this.coverage.greaterThan(0).and(this.shadowVisibility.greaterThan(0)), () => {
        // In float32, the point's height against the shell comes out within a metre near the ground.
        const scaledOrigin = positionKilometers.mul(this.inverseRadii).toConst()
        const scaledOffset = dot(scaledOrigin, scaledOrigin).sub(1).toConst()
        const sheet = shellCrossing(scaledOrigin, scaledOffset, direction.mul(this.inverseRadii))
        const outside = scaledOffset.greaterThan(0)
        const distanceKilometers = select(outside, sheet.near, sheet.far).toConst()
        // From beneath the shell every ray meets it, those through the ground too: the ground hides those.
        const scaledGroundOrigin = positionKilometers.mul(GROUND_INVERSE_RADII).toConst()
        const ground = shellCrossing(scaledGroundOrigin, dot(scaledGroundOrigin, scaledGroundOrigin).sub(1), direction.mul(GROUND_INVERSE_RADII))
        const groundUp = positionKilometers.mul(GROUND_INVERSE_RADII).mul(GROUND_INVERSE_RADII).normalize()
        const throughGround = ground.hits
          .and(ground.near.greaterThan(0))
          .and(ground.near.lessThan(distanceKilometers))
          .or(dot(direction, groundUp).lessThan(0).and(ground.far.greaterThan(0)).and(ground.near.lessThanEqual(0)))

        If(sheet.hits.and(distanceKilometers.greaterThan(0)).and(throughGround.not()), () => {
          const point = positionKilometers.add(direction.mul(distanceKilometers)).toConst()
          const up = point.mul(this.inverseSquaredRadii).normalize().toConst()
          const incidence = max(abs(dot(direction, up)), 0.02).toConst()
          const footprintKilometers = max(distanceKilometers.mul(REFLECTION_DETAIL_SHARE), 0.05).div(incidence)
          const density = this.density(point, footprintKilometers).toConst()

          If(density.greaterThan(0), () => {
            const opticalDepth = density.mul(this.maximumOpticalDepth).toConst()
            const viewOpticalDepth = opticalDepth.div(incidence).toConst()
            const alpha = cloudOpacity(viewOpticalDepth).mul(this.shadowVisibility).toConst()
            const fromAbove = select(outside, saturate(density.mul(DOME_TOP_LIGHT_GAIN)), float(0))
            const light = vec3(this.light(atmosphere, point, up, direction, opticalDepth, viewOpticalDepth, alpha, fromAbove, this.shadowVisibility)).toVar()

            if (atmosphere !== null && cameraNodes !== null) {
              const from = {
                positionKilometers,
                atmospherePosition: atmosphere.context.toAtmosphereFrame(positionKilometers),
                directionRotation: cameraNodes.directionRotation,
              }
              const air = atmosphere.context.getAerialPerspective(from, direction, distanceKilometers)

              light.assign(light.mul(air.transmittance).add(air.radiance.mul(alpha)))
            }

            result.assign(vec4(light, float(1).sub(alpha)))
          })
        })
      })

      return result
    })() as unknown as Node<'vec4'>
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

      If(this.coverage.greaterThan(0).and(this.shadowVisibility.greaterThan(0)).and(this.shadowsOn.greaterThan(0.5)), () => {
        // The ray against the shell scaled to a unit sphere, from beneath it: the far root. In float32, the fragment's
        // height under the shell comes out within a metre.
        const scaledOrigin = positionKilometers.mul(this.inverseRadii).toConst()
        const scaledDirection = lightDirection.mul(this.inverseRadii).toConst()
        const a = dot(scaledDirection, scaledDirection).toConst()
        const b = dot(scaledOrigin, scaledDirection).toConst()
        const scaledOffset = dot(scaledOrigin, scaledOrigin).sub(1).toConst()

        If(scaledOffset.lessThan(0), () => {
          const distanceKilometers = b
            .negate()
            .add(sqrt(max(b.mul(b).sub(a.mul(scaledOffset)), 0)))
            .div(a)
          const point = positionKilometers.add(lightDirection.mul(distanceKilometers)).toConst()
          const up = point.mul(this.inverseSquaredRadii).normalize()
          const density = this.density(point, pixelSizeKilometers).toConst()

          If(density.greaterThan(0), () => {
            const slantOpticalDepth = density.mul(this.maximumOpticalDepth).div(max(dot(lightDirection, up), 0.05))
            const transmitted = diffuseTransmittance(slantOpticalDepth)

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
    const drifted = this.driftedPoint(point)
    const { cloudOctaves } = CLOUD_QUALITY_LEVELS[this.qualityValue]

    return this.cloudField(drifted, this.localCoverage(point, drifted, footprintKilometers), footprintKilometers, cloudOctaves)
  }

  /** `noisePointForWind`: the point turned back by the wind's angle, so the clouds move east. */
  protected driftedPoint(point: Node<'vec3'>): Node<'vec3'> {
    return vec3(
      point.x.mul(this.windCosine).add(point.y.mul(this.windSine)),
      point.y.mul(this.windCosine).sub(point.x.mul(this.windSine)),
      point.z,
    ).toConst() as unknown as Node<'vec3'>
  }

  /** The share of the sky under cloud around a point, 0 to 1: from the coverage map once loaded, else from the weather noise. */
  protected localCoverage(point: Node<'vec3'>, drifted: Node<'vec3'>, footprintKilometers: Node<'float'>): Node<'float'> {
    const { weatherOctaves } = CLOUD_QUALITY_LEVELS[this.qualityValue]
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
      // At level 0, as every lookup here: the cloud textures have no mipmaps, so it reads the same, and a lookup with
      // implicit derivatives inside the marches' loops makes shader compilers unroll them (seconds per pipeline).
      const mapped = this.coverageTexture.sample(vec2(longitude.div(2 * Math.PI).add(0.5), float(0.5).sub(latitude.div(Math.PI)))).level(float(0)).r

      localCoverage.assign(saturate(mapped.add(this.coverage.sub(0.5).mul(2))))
    }).Else(() => {
      const weather = this.fractalNoise(
        drifted.div(this.weatherSizeKilometers).add(this.seedOffset),
        this.weatherSizeKilometers,
        footprintKilometers,
        weatherOctaves,
        0,
        0,
        0.5,
      )

      localCoverage.assign(saturate(this.weatherCoverage.add(weather.value.sub(0.5).mul(WEATHER_CONTRAST))))
    })

    return localCoverage as unknown as Node<'float'>
  }

  /**
   * The clouds' density at a drifted point under `localCoverage`, 0 to 1, from `octaves` octaves of the clouds' noise
   * thresholded by it: cores thicker than edges.
   */
  protected cloudField(drifted: Node<'vec3'>, localCoverage: Node<'float'>, footprintKilometers: Node<'float'>, octaves: number): Node<'float'> {
    const { value, threshold, shown } = this.cloudNoise(drifted, localCoverage, footprintKilometers, octaves)
    // Where the clouds' octaves are too fine to draw, the noise is its mean, 0.5, and the threshold alone would cut the
    // weather's coverage into hard blobs: the edge widens instead, so far clouds thin out over the weather's partly cloudy areas.
    const edgeWidth = mix(float(UNRESOLVED_EDGE_WIDTH), float(RESOLVED_EDGE_WIDTH), shown).toConst()
    const edge = smoothstep(threshold.sub(edgeWidth), threshold.add(edgeWidth), value)
    const core = saturate(value.sub(threshold).div(COVERAGE_NOISE_SPREAD)).mul(0.6).add(0.4)

    return edge.mul(core).mul(saturate(this.coverage.mul(50))) as unknown as Node<'float'>
  }

  /**
   * The clouds' noise at a drifted point and its threshold for `localCoverage` (`coverageThreshold`, per pixel): the
   * clouds are where the value is over the threshold, thicker the further over.
   */
  protected cloudNoise(
    drifted: Node<'vec3'>,
    localCoverage: Node<'float'>,
    footprintKilometers: Node<'float'>,
    octaves: number,
  ): { value: Node<'float'>; threshold: Node<'float'>; shown: Node<'float'> } {
    // Cirrus' noise squeezed north to south (along the polar axis), so its streaks run east to west away from the poles.
    const streaked = vec3(drifted.x, drifted.y, drifted.z.mul(this.streaks.mul(CIRRUS_STRETCH - 1).add(1)))
    // Octaves are culled between their widths east to west and north to south: fine fibres, with the shimmer of the
    // narrowest left to the octaves' fade.
    const streakedFootprint = footprintKilometers.mul(this.streaks.mul(Math.sqrt(CIRRUS_STRETCH) - 1).add(1))
    const cloud = this.fractalNoise(
      streaked.div(this.cloudSizeKilometers).add(this.seedOffset.yzx),
      this.cloudSizeKilometers,
      streakedFootprint,
      octaves,
      100,
      1,
      CLOUD_PERSISTENCE,
      CLOUD_QUALITY_LEVELS[this.qualityValue].cloudOctaves,
    )
    const threshold = float(0.5)
      .add(
        float(0.5)
          .sub(localCoverage)
          .mul(2 * COVERAGE_NOISE_SPREAD),
      )
      .toConst() as unknown as Node<'float'>
    // Cirrus' fibres: the noise folded about its mean (ridged), so the clouds are thin strands along its crossings. Spread
    // back over the same range so the coverage holds: the folded noise crowds near 0 (about half of it within a third of
    // the spread, for noise within the spread two thirds of the time), which the power evens out.
    const folded = saturate(abs(cloud.value.sub(0.5)).div(COVERAGE_NOISE_SPREAD))
    const ridged = float(0.5 + COVERAGE_NOISE_SPREAD).sub(pow(folded, RIDGE_EVENING_POWER).mul(2 * COVERAGE_NOISE_SPREAD))
    const value = mix(cloud.value, ridged, this.streaks) as unknown as Node<'float'>

    return { value, threshold, shown: cloud.shown }
  }

  /**
   * The layer's clouds over a drifted point, for the volume (`CloudEnvelope`): its share of cover rises from none a little
   * outside the layer's cloud edge to all of it inside, so single clouds stray past the edge and thin out towards it, and
   * the cover averages the layer's; the tops rise from `VOLUME_LOWEST_TOP` outside the edge (two thirds of the thickness at it) to the full thickness in the cores.
   */
  protected volumeEnvelope(drifted: Node<'vec3'>, localCoverage: Node<'float'>, heaping: Node<'float'>, footprintKilometers: Node<'float'>): CloudEnvelope {
    const { value, threshold } = this.cloudNoise(drifted, localCoverage, footprintKilometers, VOLUME_CLOUD_OCTAVES)
    const margin = value.sub(threshold).div(COVERAGE_NOISE_SPREAD).toConst()
    // Stratus covers its area in full, with a sharper edge about the same place; from stratocumulus up, the clouds are lumps.
    const lumpiness = smoothstep(0, 0.5, heaping).toConst() as unknown as Node<'float'>
    const coverageGain = mix(float(STRATUS_COVERAGE_GAIN), float(VOLUME_COVERAGE_GAIN), lumpiness)
    const edgeCoverage = mix(float(0.5), float(VOLUME_EDGE_COVERAGE), lumpiness)

    return {
      coverage: saturate(margin.mul(coverageGain).add(edgeCoverage))
        .mul(saturate(this.coverage.mul(50)))
        .toConst() as unknown as Node<'float'>,
      top: mix(float(VOLUME_LOWEST_TOP), float(1), saturate(margin.mul(VOLUME_TOP_GAIN).add(0.5)))
        .mul(heapedTop(heaping))
        .toConst() as unknown as Node<'float'>,
      heaping,
      lumpiness,
    }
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
    normalizingOctaves = octaves,
  ): { value: Node<'float'>; shown: Node<'float'> } {
    const sum = float(0).toVar()
    const shown = float(0).toVar()
    // Normalised over `normalizingOctaves`: fewer octaves read are the full noise without its finest detail.
    let amplitudes = 0

    for (let octave = 0; octave < normalizingOctaves; octave++) amplitudes += persistence ** octave

    // A loop in the shader, not one unrolled here: shader compilers inline every noise call, and unrolled, the octaves
    // of every fractal in both marches made the clouds' pass take seconds to compile (over a minute on WebGL 2). The
    // octaves only get finer, so the first one too fine to show ends it, as skipping every later one did.
    const frequency = float(1).toVar()
    const amplitude = float(1).toVar()

    // Its counter shadows the `i` of a march that calls this, which WGSL and GLSL allow: nothing passed in reads it.
    Loop(loopBound(octaves), ({ i }) => {
      const octave = float(i).toConst()
      const weight = saturate(sizeKilometers.div(frequency).div(footprintKilometers.mul(SMALLEST_OCTAVE_PIXELS)).sub(1)).toConst()

      If(weight.lessThanEqual(0), () => {
        Break()
      })
      // Each octave from its own corner of the noise; the clouds' octaves drift through it as they reshape.
      const corner = vec3(octave.mul(17.13), octave.mul(31.71), octave.mul(7.37))
        .add(offset)
        .add(vec3(0, 0, this.evolution.mul(float(evolution).div(octave.add(1)))))

      sum.addAssign(mx_noise_float(position.mul(frequency).add(corner)).mul(weight.mul(amplitude)))
      shown.addAssign(weight.mul(amplitude))
      frequency.mulAssign(2)
      amplitude.mulAssign(persistence)
    })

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
    const transmitted = diffuseTransmittance(opticalDepth).toConst()

    if (atmosphere === null) {
      const shade = mix(float(UNLIT_BASE).add(transmitted.mul(UNLIT_TOP - UNLIT_BASE)), float(UNLIT_TOP), fromAbove)

      return vec3(shade).mul(alpha) as unknown as Node<'vec3'>
    }

    const { sun, sky, moon } = atmosphere.getSunAndSkyIlluminanceNode(point, up, { overcast: false })
    const sunCosine = dot(up, this.sunDirection).toConst()
    // The Moon lights the tops as a faint sun from its own direction (0 by day), so night clouds stand out against the moonlit sky.
    const irradiance = sun
      .mul(lightOnTop(sunCosine))
      .add(moon.mul(lightOnTop(dot(up, atmosphere.context.nightSky.moonDirection))))
      .add(sky)
    // From above, a white diffuse reflector over what it hides; from below, the share the layer lets through.
    const diffuse = irradiance.mul(mix(transmitted, float(1), fromAbove).mul(CLOUD_ALBEDO / Math.PI)).mul(alpha)
    // Henyey-Greenstein's forward lobe, single scattered through the layer (τ e^-τ), only from beneath a sunlit cloud.
    const g = FORWARD_ASYMMETRY
    const scatteringCosine = dot(direction, this.sunDirection)
    const phase = float((1 - g * g) / (4 * Math.PI)).div(pow(float(1 + g * g).sub(scatteringCosine.mul(2 * g)), 1.5))
    const throughLayer = viewOpticalDepth.mul(exp(viewOpticalDepth.negate()))
    const forward = sun.mul(
      phase
        .mul(throughLayer)
        .mul(
          float(1)
            .sub(fromAbove)
            .mul(smoothstep(0, 0.05, sunCosine)),
        )
        .mul(visibility),
    )

    return diffuse.add(forward) as unknown as Node<'vec3'>
  }
}

/** Sets `target` to one over the radii (`power` 1) or their squares (2) of the ellipsoid lifted by `altitudeKilometers`. */
const setInverseRadii = (target: Vector3, altitudeKilometers: number, power: number): void => {
  const equatorial = WGS84_EQUATORIAL_RADIUS_METERS / 1000 + altitudeKilometers
  const polar = WGS84_POLAR_RADIUS_METERS / 1000 + altitudeKilometers

  target.set(1 / equatorial ** power, 1 / equatorial ** power, 1 / polar ** power)
}

/** Heights above the clouds' top over which the overcast they set fades out, metres: gone by a low orbit's view. */
const OVERCAST_FADE_START_METERS = 20_000
/** How far past the middle between two cloud layers the camera goes before their draw order flips. */
const LAYER_ORDER_MARGIN_METERS = 50
const OVERCAST_FADE_END_METERS = 200_000

/**
 * Frames drawn after the view, the settings or the scene change, for the clouds rebuilt from the frames before to
 * converge: what the history still holds of the old view fades by `CLOUD_HISTORY_WEIGHT` each frame, under 3 % after these.
 */
const SETTLE_FRAMES = 32

/** How much of a cloud's dome is lit as its top, by its density there: over 1 / this, all of it. */
const DOME_TOP_LIGHT_GAIN = 1.5
/** The finest detail `reflectionRadiance` keeps, as a share of the distance to the clouds. */
const REFLECTION_DETAIL_SHARE = 0.004
/** One over the WGS84 ellipsoid's radii, per kilometre: the ground `reflectionRadiance` lets no ray through. */
const GROUND_INVERSE_RADII = vec3(1000 / WGS84_EQUATORIAL_RADIUS_METERS, 1000 / WGS84_EQUATORIAL_RADIUS_METERS, 1000 / WGS84_POLAR_RADIUS_METERS)
/**
 * The share of a light from `cosine` (against the vertical) that a cloud's top catches: its flat share, plus what its
 * lumps facing the light catch at a low angle (`LUMP_LIGHT_SHARE`).
 */
const lightOnTop = (cosine: Node<'float'>): Node<'float'> => {
  return max(cosine, 0)
    .mul(1 - LUMP_LIGHT_SHARE)
    .add(smoothstep(-0.05, 0.15, cosine).mul(LUMP_LIGHT_SHARE)) as unknown as Node<'float'>
}

/** What the volumetric march finds along a pixel's ray (`Clouds.marchVolume`): shader variables. */
interface CloudVolume {
  /** The light it scatters towards the camera, premultiplied. */
  radiance: Node<'vec3'>
  /** The share of what is behind it that it lets through. */
  transmittance: Node<'float'>
  /** The mean distance of its light, kilometres: where it is hazed from. */
  distanceKilometers: Node<'float'>
}

/** The layer's clouds over a point of the volume (`Clouds.volumeEnvelope`): shader values. */
interface CloudEnvelope {
  /** The share of the sky the 3D shape noise covers, 0 to 1. */
  coverage: Node<'float'>
  /** How high the clouds may rise, as a share of the thickness. */
  top: Node<'float'>
  /** How heaped they are, 0 (stratus) to 1 (cumulus). */
  heaping: Node<'float'>
  /** How lumpy rather than smooth: 0 for stratus, 1 from stratocumulus up. */
  lumpiness: Node<'float'>
}

/** Under this thickness the layer is a sheet, never a volume, kilometres. */
const VOLUME_SMALLEST_THICKNESS_KILOMETERS = 0.1
/** The volume's first steps against its mean step: the steps lengthen from there to 2 - this at the far end. */
const VOLUME_NEAR_STEP_SHARE = 0.3
/**
 * How far past where a ray enters the layer the volume's clouds are taken to be, for reprojecting them into the frame
 * before, kilometres: about where the march through them becomes opaque.
 */
const VOLUME_REPROJECTION_DEPTH_KILOMETERS = 1.5
/** The volume's steps along a short ray are about this long at least, kilometres, and at least this many. */
const VOLUME_SHORTEST_STEP_KILOMETERS = 0.08
const VOLUME_FEWEST_STEPS = 24
/** Through clear air the volume's march strides this many steps at a time, after this many clear steps in a row. */
const VOLUME_CLEAR_STRIDE = 3
const VOLUME_CLEAR_STEPS_BEFORE_STRIDE = 2
/** Iterations past the most steps, for the step backs where a stride lands in a cloud. */
const VOLUME_STEP_BACK_BUDGET = 24
/** The march ends once this little of the light from behind gets through. */
const VOLUME_OPAQUE_TRANSMITTANCE = 0.01
/** Octaves of the clouds' noise that set the volume's envelope (20 to 5 km with the default size); the 3D noise does the rest. */
const VOLUME_CLOUD_OCTAVES = 3
/** The tiles of the shape noise (lumps of about 1.5 km down to 375 m) and of the detail noise (375 m down to 90 m), kilometres. */
const VOLUME_SHAPE_TILE_KILOMETERS = 6
const VOLUME_DETAIL_TILE_KILOMETERS = 1.5
/** How fast the density rises from the shape noise's threshold to the densest cloud. */
const VOLUME_DENSITY_CONTRAST = 4
/** How far the detail noise eats into the clouds' edges, 0 to 1. */
const VOLUME_DETAIL_EROSION = 0.45
/** The detail noise turns from wisps at a cloud's base to billows by one over this share of its top's height. */
const VOLUME_BILLOW_RISE = 3
/** How fast Beer-powder fades with the cloud's local density: 1 - e^(-scale × density) at a step. */
const VOLUME_POWDER_DENSITY_SCALE = 4.3

/**
 * The mean of the Beer-powder over the light a thick cloud reflects from its rounded top (seen from above under an
 * overhead sun, where it applies in full), for a `densityScale`: modelled by a march down columns of the volume under a
 * full cover, over the shape noise (0.78 at 0.5, 0.67 at 1, 0.54 at 2), within 3 %. Its thin, wispy top weighs more than
 * its saturated core.
 */
const cloudPowderMean = (densityScale: number): number => {
  return 0.67 * Math.max(densityScale, 0.05) ** -0.26
}
/**
 * The share of the thickness over which a cloud's base fades in, and the share of its top's height from which the
 * profile narrows to none at the top: only the strongest lumps of the shape noise rise past it.
 */
const VOLUME_BASE_SOFTNESS = 0.06
const VOLUME_TOP_NARROWING = 0.25
/**
 * The volume's cover at the layer's cloud edge, and how fast it grows inwards (and shrinks outwards) per
 * `COVERAGE_NOISE_SPREAD` of the clouds' noise over its threshold.
 */
const VOLUME_EDGE_COVERAGE = 0.45
/** Under this cover, the shape noise would have to beat 0.9 to draw anything (a few texels in a hundred): the step is skipped. */
const VOLUME_SMALLEST_COVERAGE = 0.1
const VOLUME_COVERAGE_GAIN = 1
/**
 * The share of the thickness the clouds' tops reach at a heaping (0 stratus, 0.5 stratocumulus, 1 cumulus): a fifth for
 * stratus, about two fifths for stratocumulus, all of it for cumulus.
 */
const heapedTop = (heaping: Node<'float'>): Node<'float'> => {
  return heaping
    .mul(heaping)
    .mul(1 - STRATUS_TOP_SHARE)
    .add(STRATUS_TOP_SHARE) as unknown as Node<'float'>
}
/** `heapedTop` on the CPU. */
const heapedTopShare = (heaping: number): number => {
  return STRATUS_TOP_SHARE + (1 - STRATUS_TOP_SHARE) * heaping * heaping
}
const STRATUS_TOP_SHARE = 0.2
/** With `cloudType: 'varied'`, the regions of one type against `weatherSizeMeters`, and how sharply the types part. */
const HEAPING_REGION_SHARE = 0.5
const HEAPING_CONTRAST = 3
/** Stratus: the share of its top from which its profile narrows, the floor its shape noise is pressed to, its cover's gain, and its erosion against cumulus'. */
const STRATUS_TOP_NARROWING = 0.7
const STRATUS_SHAPE_FLOOR = 0.6
const STRATUS_COVERAGE_GAIN = 3
const STRATUS_EROSION_SHARE = 0.5
/** The clouds' lowest tops, a third of `COVERAGE_NOISE_SPREAD` outside the layer's cloud edge, as a share of the thickness, and how fast they rise inwards. */
const VOLUME_LOWEST_TOP = 0.35
const VOLUME_TOP_GAIN = 1.5
/**
 * The clouds' mean density below their top under a full cover, against their densest: what light crosses on its way
 * down. It goes about as the square of the cover (measured over the shape noise: 0.76 at a full cover, 0.39 at 0.7,
 * 0.14 at 0.45).
 */
const VOLUME_MEAN_DENSITY = 0.75
/**
 * The longest path the light takes through a cloud to a point in it, kilometres: at a low light, it comes in through the
 * cloud's flank rather than down its column.
 */
const VOLUME_LONGEST_LIGHT_PATH_KILOMETERS = 1.5
const VOLUME_LOWEST_LIGHT_COSINE = 0.05
/**
 * A loop's iteration count as a uniform rather than a constant, so that shader compilers do not unroll the loop (and
 * copy its body, inlined noise calls included, once per iteration). The loops end on their own conditions.
 */
const loopBound = (count: number): UniformNode<'int', number> => {
  return uniform(count, 'int') as unknown as UniformNode<'int', number>
}

/** The steps towards the sun from each lit point in the volume, and how far they reach, kilometres. */
const LIGHT_STEPS = 5
/** Past this distance from the camera, kilometres, the light march takes `FAR_LIGHT_STEPS` steps over the same reach. */
const VOLUME_FULL_LIGHT_MARCH_KILOMETERS = 12
const FAR_LIGHT_STEPS = 2
const VOLUME_LIGHT_MARCH_KILOMETERS = 1.2
/** The light march stops past this optical depth towards the sun (under 2 % gets through), and skips steps that add under this share of the light. */
const VOLUME_OPAQUE_LIGHT_DEPTH = 4
const VOLUME_FAINTEST_STEP = 1e-3
/**
 * The share of the sunlight and skylight the ground reflects up into the clouds' bases: a mean over land and sea (0.06
 * to 0.25), halved for the ground the clouds shade.
 */
const VOLUME_GROUND_ALBEDO = 0.08
/** The skylight a cloud's base gets against its top. */
const VOLUME_BASE_SKY_SHARE = 0.35
/** How much of the cloud's optical depth above a point dims the skylight there (it comes from all around, not only from above). */
const VOLUME_SKY_DEPTH_SCALE = 0.25
/** Without an atmosphere: the light on the volume, from overhead and from the sky. */
const UNLIT_VOLUME_SUN = 4
const UNLIT_VOLUME_SKY = 2
/**
 * Light scattered many times through a cloud (Wrenninge's octaves): each octave a share of the light, through a share
 * of the optical depth, with a share of the phase function's asymmetry.
 */
const MULTIPLE_SCATTERING_OCTAVES: readonly { share: number; depthScale: number; asymmetryScale: number }[] = [
  { share: 1, depthScale: 1, asymmetryScale: 1 },
  { share: 0.7, depthScale: 0.5, asymmetryScale: 0.5 },
  { share: 0.49, depthScale: 0.25, asymmetryScale: 0.25 },
  { share: 0.34, depthScale: 0.125, asymmetryScale: 0.125 },
]
/** The two lobes of the droplets' phase function: forward (the silver lining) and back, and the forward one's share. */
const FORWARD_LOBE_ASYMMETRY = 0.75
const BACKWARD_LOBE_ASYMMETRY = -0.25
const FORWARD_LOBE_SHARE = 0.7
/** How much of the optical depth dims the light scattered past the octaves: it reaches deeper than the last octave, not as deep as light through clear air, so cores shade themselves. */
const REMAINING_SCATTERING_DEPTH_SCALE = 1 / 8

const remainingScatteringShare = (): number => {
  const phase = (cosine: number, asymmetry: number): number =>
    (1 - asymmetry * asymmetry) / (4 * Math.PI * (1 + asymmetry * asymmetry - 2 * asymmetry * cosine) ** 1.5)
  // Straight down, against an overhead sun: the view and the light cross the same optical depth t, so each octave adds
  // its share and phase times the integral of e^-t e^(-depthScale t), 1 / (1 + depthScale).
  const octaves = MULTIPLE_SCATTERING_OCTAVES.reduce((sum, { share, depthScale, asymmetryScale }) => {
    const backPhase =
      FORWARD_LOBE_SHARE * phase(-1, FORWARD_LOBE_ASYMMETRY * asymmetryScale) + (1 - FORWARD_LOBE_SHARE) * phase(-1, BACKWARD_LOBE_ASYMMETRY * asymmetryScale)

    return sum + (share * backPhase) / (1 + depthScale)
  }, 0)

  return Math.max(1 / Math.PI - octaves, 0) * (1 + REMAINING_SCATTERING_DEPTH_SCALE) * 4 * Math.PI
}

/**
 * The share of that light, isotropic: what the octaves leave out of a thick cloud's reflection. Set so that a thick cloud
 * seen from straight above under an overhead sun reflects as the far layer does (a white diffuser, `CLOUD_ALBEDO / π`
 * of the irradiance): the four octaves alone give under a third of that, and the volume drew grey against the layer.
 */
const REMAINING_SCATTERING_SHARE = remainingScatteringShare()

/** The droplets' phase function as two Henyey-Greenstein lobes, their asymmetries scaled by `asymmetryScale`. */
const dualLobePhase = (cosine: Node<'float'>, asymmetryScale: number): Node<'float'> => {
  return mix(
    henyeyGreenstein(cosine, BACKWARD_LOBE_ASYMMETRY * asymmetryScale),
    henyeyGreenstein(cosine, FORWARD_LOBE_ASYMMETRY * asymmetryScale),
    FORWARD_LOBE_SHARE,
  ) as unknown as Node<'float'>
}

/**
 * Octaves of the clouds' noise the steps through the thickness search with (20 to 5 km with the default size): the
 * cloud's outline at a slant. The fine octaves are read once, where the search ends.
 */
const MARCH_SEARCH_OCTAVES = 3
/**
 * The density drawn where the search ends is at least this share of the coarse density found there: the fine octaves
 * may thin a cloud's edge, not open a hole the search has already closed (the clouds behind are not searched).
 */
const MARCH_SEARCH_DENSITY_FLOOR = 0.5

/** Below this density the steps through the thickness see clear air: no cloud rises from it. */
const MARCH_SMALLEST_DENSITY = 0.01

/** What a cloud passes of the light along an optical depth, diffusely (two-stream, after the cloud's phase asymmetry). */
const diffuseTransmittance = (opticalDepth: Node<'float'>): Node<'float'> => {
  return float(1).div(opticalDepth.mul(0.75 * (1 - CLOUD_ASYMMETRY)).add(1)) as unknown as Node<'float'>
}

/**
 * What a cloud hides of what is behind it, from its optical depth along the view: light through it diffusely (two-stream)
 * counts as hidden only in part, so thin cloud veils the ground instead of darkening it; thick cloud hides it all.
 */
const cloudOpacity = (viewOpticalDepth: Node<'float'>): Node<'float'> => {
  const transmitted = diffuseTransmittance(viewOpticalDepth)

  return float(1).sub(pow(transmitted, 3)) as unknown as Node<'float'>
}

/**
 * A ray from a camera against a shell scaled to a unit sphere (`scaledCamera`, `scaledOffset` from the CPU in double
 * precision; `scaledDirection` the direction over the shell's radii): whether it meets it and both roots, near and far.
 */
const shellCrossing = (
  scaledCamera: Node<'vec3'>,
  scaledOffset: Node<'float'>,
  scaledDirection: Node<'vec3'>,
): { hits: Node<'bool'>; near: Node<'float'>; far: Node<'float'> } => {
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

const fractional = (value: number): number => {
  return value - Math.floor(value)
}

/** The render pass's order among the radiance passes, for the cloud layer nearest the camera's height (the others run before). */
const CLOUD_PASS_ORDER = -100

/** The cloud layers installed on each earth. */
const layersByEarth = new WeakMap<Earth, Set<Clouds>>()

const layersOf = (earth: Earth): Set<Clouds> => {
  let layers = layersByEarth.get(earth)

  if (layers === undefined) layersByEarth.set(earth, (layers = new Set()))

  return layers
}

/** Whether two resolved states are the same in every setting. */
const sameCloudState = (a: CloudState, b: CloudState): boolean => {
  for (const key of Object.keys(a) as (keyof CloudState)[]) if (a[key] !== b[key]) return false

  return true
}

/**
 * Registers the earth's cloud layers' sky layers lowest first: a reflecting sea sees them from below, so the low layer
 * is in front (`SkyLayerRegistry` composes the first in front). Re-registers only when the order changed.
 */
const orderSkyLayers = (earth: Earth): void => {
  const layers = [...layersOf(earth)]
    .filter(layer => layer.isInstalled)
    .sort((a, b) => a.state.altitudeMeters - b.state.altitudeMeters || (a.name < b.name ? -1 : 1))
  const wanted = layers.map(layer => layer.name)
  const registered = skyLayerOrderByEarth.get(earth) ?? []
  // The layers registered in that order, without the ones uninstalled since (their context removed theirs).
  const current = registered.filter(name => wanted.includes(name))

  if (layers.every(layer => layer.hasSkyLayer) && current.length === wanted.length && current.every((name, index) => name === wanted[index])) return

  for (const layer of layers) layer.setSkyLayerRegistered(false)

  for (const layer of layers) layer.setSkyLayerRegistered(true)

  skyLayerOrderByEarth.set(earth, wanted)
}

/** The names of each earth's cloud layers in the order their sky layers were registered. */
const skyLayerOrderByEarth = new WeakMap<Earth, string[]>()

/** The cloud layers setting each atmosphere's overcast, with what each asks for and the atmosphere's values before. */
interface OvercastEntry {
  before: { sunOcclusion: number; overcastTopMeters: number }
  layers: Map<Clouds, { sunOcclusion: number; topMeters: number }>
  /** The camera's height when a layer last joined, metres above the ellipsoid. */
  cameraHeightMeters: number
}
const overcastByAtmosphere = new WeakMap<Atmosphere, OvercastEntry>()

/**
 * Sets an atmosphere's overcast from every cloud layer over it: the light they let through together (each layer's share
 * multiplied), up to the highest top of those that shade the camera.
 */
const joinOvercast = (atmosphere: Atmosphere, layer: Clouds, sunOcclusion: number, topMeters: number, cameraHeightMeters: number): void => {
  let entry = overcastByAtmosphere.get(atmosphere)

  if (entry === undefined) {
    entry = { before: { sunOcclusion: atmosphere.sunOcclusion, overcastTopMeters: atmosphere.overcastTopMeters }, layers: new Map(), cameraHeightMeters }
    overcastByAtmosphere.set(atmosphere, entry)
  }

  entry.cameraHeightMeters = cameraHeightMeters
  const joined = entry.layers.get(layer)

  if (joined === undefined) entry.layers.set(layer, { sunOcclusion, topMeters })
  else {
    // In place: this runs every frame.
    joined.sunOcclusion = sunOcclusion
    joined.topMeters = topMeters
  }

  applyOvercast(atmosphere, entry)
}

/** Takes a layer out of an atmosphere's overcast; the last one out puts back the values from before. */
const leaveOvercast = (atmosphere: Atmosphere, layer: Clouds): void => {
  const entry = overcastByAtmosphere.get(atmosphere)

  if (entry === undefined || !entry.layers.delete(layer)) return

  if (entry.layers.size > 0) {
    applyOvercast(atmosphere, entry)

    return
  }

  atmosphere.sunOcclusion = entry.before.sunOcclusion
  atmosphere.overcastTopMeters = entry.before.overcastTopMeters
  overcastByAtmosphere.delete(atmosphere)
}

/**
 * Under at least one layer's top, only the layers over the camera shade its sky (one between two decks sees the upper
 * one's grey, not the lower one's); above them all, every layer does, fading out towards space.
 */
const applyOvercast = (atmosphere: Atmosphere, { layers, cameraHeightMeters }: OvercastEntry): void => {
  let under = false

  for (const { topMeters } of layers.values()) if (topMeters > cameraHeightMeters) under = true

  let through = 1
  let topMeters = -Infinity
  let anyTop = -Infinity

  for (const { sunOcclusion, topMeters: top } of layers.values()) {
    if (under && top <= cameraHeightMeters) continue

    through *= 1 - sunOcclusion
    anyTop = Math.max(anyTop, top)
    if (sunOcclusion > 1e-4) topMeters = Math.max(topMeters, top)
  }

  atmosphere.sunOcclusion = 1 - through
  atmosphere.overcastTopMeters = Number.isFinite(topMeters) ? topMeters : anyTop
}
