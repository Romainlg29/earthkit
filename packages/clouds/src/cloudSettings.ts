/** The clouds' settings, all optional: what `Clouds.setSettings` takes and `CloudOptions` extends. Changing them updates uniforms only. */
export interface CloudSettings {
  /** The clouds' height above the ellipsoid, metres: 1000 to 2000 for low cumulus, 6000 and more for high cloud. Default: 3000. */
  altitudeMeters?: number
  /**
   * How far the densest clouds rise above their base at `altitudeMeters`, metres, 0 to 20 000: seen at a slant (towards the
   * horizon, from a plane), thick clouds stand up from the layer and hide one another, and the camera flies through
   * them (from 100 m on). 0 draws a flat sheet.
   * Default: 1500.
   */
  thicknessMeters?: number
  /** The share of the sky under cloud, 0 (clear) to 1 (overcast). Default: 0.5. */
  coverage?: number
  /** Scales the clouds' optical depth: under 1 thinner, paler clouds, over 1 thicker, greyer bases. Default: 1. */
  densityScale?: number
  /**
   * The wind carrying the clouds, m/s, from `windDirectionDegrees` (negative towards it), and slowly reshaping them. Non-zero
   * keeps frames coming while the clouds show, on hosts that render on demand. Default: 0.
   */
  windMetersPerSecond?: number
  /**
   * The direction the wind blows from around the camera, degrees clockwise from north, as in a weather report. Far away the
   * clouds turn with the globe. Cirrus' fibres lie along it where the camera is
   * when it is set, and are laid anew at each change: do not animate it. Default: 270, from the west: they drift east.
   */
  windDirectionDegrees?: number
  /**
   * Whether the wind blows by the earth's `date` as it changes, not only by the time between frames: scrubbing the time of
   * day carries the clouds as far as the wind would in that time, and back again to the same sky (a coverage map too) for a
   * camera that stays there.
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
   * another, mostly heaped (stratus the rarest). Seen at a slant and in the volume. `'cirrus'` is
   * thin ice drawn out along the wind, never thinner than 800 m, that lets most light through, for a high layer
   * (`altitudeMeters` 8000 to 12 000) over another. Default: `'varied'`.
   */
  cloudType?: CloudType | 'varied'
  /**
   * How far one sees through the rain or snow falling under the thickest clouds, metres: grey shafts hang from their
   * cores to the ground, thinning out at the cells' edges, seen from below the layer. `Infinity` draws none; 1000 to
   * 5000 is moderate rain, a few hundred heavy snow. The first value under `Infinity` builds the shafts' pass once.
   * Default: `Infinity`.
   */
  showerVisibilityMeters?: number

  /**
   * Whether the clouds shade the ground, the sea and models from the sun (`registerSunShadow`): about as many noise reads
   * per lit pixel as the clouds take per sky pixel. Needs an atmosphere. Once on, the shadow stays registered while the
   * clouds are installed, turned off by a uniform, so turning it off and on again compiles nothing (clouds installed
   * with it off register none until it is first turned on). Default: true.
   */
  shadows?: boolean
  /**
   * Whether the clouds set the atmosphere's overcast (`sunOcclusion`, `overcastTopMeters`, `drawnCloudShare` and
   * `context.undrawnDeckBrightness`) from their cover over the camera, for overcast light and haze under them. Turn it off to set those yourself (or let
   * `@earthkit/weather` set them), with `drawnCloudShare` at 1 for a clear sky between the clouds; turning it off puts
   * back the values from before. Default: true.
   */
  overcast?: boolean
}

/** What `new Clouds(...)` takes: the settings plus the plugin's name, quality and noise worker, read once. */
export interface CloudOptions extends CloudSettings {
  /** Unique on an earth, as every plugin's, and the render pass's name. Default: `'clouds'`. */
  name?: string
  /**
   * How finely the clouds are drawn, read once: `'ultra'` (desktops with a strong GPU), `'high'` or `'low'` (phones), all
   * volumetric within `CLOUD_VOLUME_RANGE_METERS` of the camera (`CLOUD_QUALITY_LEVELS`), or `'auto'`: low on a touch
   * screen (a coarse pointer), ultra otherwise, at a lower resolution, then without the volume, while frames near the
   * clouds run slower than `CLOUD_SLOWEST_FRAME_SECONDS`. Default: `'auto'`.
   */
  quality?: CloudQuality | 'auto'
  /**
   * The finest quality `'auto'` picks, read once: `'high'` for a second layer above others, so that a desktop does not pay
   * for two finest volumes, while slow devices still lower it. Default: `'ultra'`.
   */
  highestQuality?: CloudQuality
  /**
   * Starts the worker that generates the volume's 3D noise, read once. Default: `createCloudNoiseWorker`, the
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
/**
 * How heaped each type's clouds are, 0 (a flat sheet) to 1 (towering): the share of the thickness they rise to follows.
 *
 * @internal
 */
export const CLOUD_TYPE_HEAPING: Record<CloudType, number> = { cirrus: 0, stratus: 0, stratocumulus: 0.5, cumulus: 1 }

/**
 * The thinnest a layer of cirrus is drawn, metres, `thicknessMeters` 0 included: ice crystals fall for hundreds of metres.
 *
 * @internal
 */
export const CIRRUS_THINNEST_METERS = 800

/**
 * The most of the screen's width and height cirrus is drawn at where clouds are rebuilt from the frames before.
 *
 * @internal
 */
export const CIRRUS_RESOLUTION_SCALE = 1 / 3

/**
 * How thick a layer is drawn, metres.
 *
 * @internal
 */
export const drawnThicknessMeters = ({ cloudType, thicknessMeters }: Pick<CloudState, 'cloudType' | 'thicknessMeters'>): number =>
  cloudType === 'cirrus' ? Math.max(thicknessMeters, CIRRUS_THINNEST_METERS) : thicknessMeters

/** Cirrus' optical depth against the other types' at the same `densityScale`: thin ice that lets most light through. */
export const CIRRUS_OPTICAL_DEPTH_SHARE = 0.025

/** What the clouds cost, volumetric near the camera at each: `'ultra'` the finest, for desktops, `'high'` in between, `'low'` for phones. */
export type CloudQuality = 'ultra' | 'high' | 'low'

/** What a quality level draws. */
export interface CloudQualityLevel {
  /** Octaves of the weather noise, from `weatherSizeMeters` down by halves. */
  weatherOctaves: number
  /** Octaves of the clouds' noise, from `cloudSizeMeters` down by halves. Octaves finer than a few pixels are skipped. */
  cloudOctaves: number
  /**
   * The most steps through the layer's thickness (`thicknessMeters`) at a slant, past the volume's reach. Views where
   * the thickness spans under two pixels (from orbit, looking down) take one sample either way.
   */
  thicknessSteps: number
  /**
   * The most steps of the volumetric march through the clouds over the first 50 km of its way to `CLOUD_VOLUME_RANGE_METERS` (longer ones follow), where they
   * are a 3D density lit by the sun, the Moon and the sky.
   */
  volumetricSteps: number
  /**
   * The share of the screen's width and height the clouds are drawn at, each frame with rays offset a little differently,
   * then rebuilt at full resolution from the frames before (`CloudTemporalNode`). Under 1.
   */
  resolutionScale: number
}

/** The settings each quality level stands for, from `low` to `ultra`. */
export const CLOUD_QUALITY_LEVELS: Readonly<Record<CloudQuality, Readonly<CloudQualityLevel>>> = {
  // The most steps through the volume, over a quarter of the pixels each frame: the costliest by far.
  ultra: { weatherOctaves: 5, cloudOctaves: 6, thicknessSteps: 12, volumetricSteps: 96, resolutionScale: 0.5 },
  // Weather down to about 60 km, clouds down to about 600 m with the default sizes.
  // A ninth of the pixels each frame.
  high: { weatherOctaves: 5, cloudOctaves: 6, thicknessSteps: 12, volumetricSteps: 64, resolutionScale: 1 / 3 },
  // Weather down to about 125 km, clouds down to about 2.5 km, and half the steps: for phones.
  low: { weatherOctaves: 4, cloudOctaves: 4, thicknessSteps: 6, volumetricSteps: 40, resolutionScale: 1 / 3 },
}

/**
 * How far from the camera the clouds are volumetric, metres: over the last `CLOUD_VOLUME_FADE_SHARE` of it they cross-fade
 * into the far layer, a height field without the volume's billows.
 */
export const CLOUD_VOLUME_RANGE_METERS = 200_000
/** The share of `CLOUD_VOLUME_RANGE_METERS` over which the volume fades into the far layer. */
export const CLOUD_VOLUME_FADE_SHARE = 0.3

/** The settings with defaults filled in, as `clouds.state` reports them. */
export interface CloudState {
  readonly altitudeMeters: number
  readonly thicknessMeters: number
  readonly coverage: number
  readonly densityScale: number
  readonly windMetersPerSecond: number
  readonly windDirectionDegrees: number
  readonly windFollowsDate: boolean
  readonly weatherSizeMeters: number
  readonly cloudSizeMeters: number
  readonly seed: number
  readonly cloudType: CloudType | 'varied'
  readonly showerVisibilityMeters: number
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
 * moves them at the wind's speed, and going back to a date goes back to its sky. Otherwise (`dateChangeSeconds` null) by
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

/**
 * `densityScale` as the optical depth it gives `cloudType`'s clouds: cirrus' a share of the others'.
 *
 * @internal
 */
export const typeDensityScale = (densityScale: number, cloudType: CloudType | 'varied'): number => {
  return cloudType === 'cirrus' ? densityScale * CIRRUS_OPTICAL_DEPTH_SHARE : densityScale
}

/** @internal */
export const DEFAULTS: CloudState = {
  altitudeMeters: 3000,
  thicknessMeters: 1500,
  coverage: 0.5,
  densityScale: 1,
  windMetersPerSecond: 0,
  windDirectionDegrees: 270,
  windFollowsDate: true,
  weatherSizeMeters: 1_000_000,
  cloudSizeMeters: 20_000,
  seed: 1,
  cloudType: 'varied',
  showerVisibilityMeters: Infinity,
  shadows: true,
  overcast: true,
}

/**
 * `'low'` on a touch screen (a coarse pointer, as phones and tablets have), `'ultra'` otherwise, `'high'` without a window.
 * With `quality: 'auto'`, clouds that prove too slow (`CLOUD_SLOWEST_FRAME_SECONDS`) are drawn at a lower resolution
 * (`CLOUD_ULTRA_RESOLUTION_SCALES`, `CLOUD_LOW_RESOLUTION_SCALES`), and without their volume only when that is not enough.
 *
 * @example
 * import { Clouds, detectCloudQuality } from '@earthkit/clouds'
 *
 * // A named quality keeps its resolution and its volume however slow the frames: pass 'auto' to let them drop.
 * const clouds = new Clouds({ quality: 'auto', coverage: detectCloudQuality() === 'low' ? 0.4 : 0.6 })
 */
export const detectCloudQuality = (): CloudQuality => {
  const query = (globalThis as { matchMedia?: (query: string) => { matches: boolean } }).matchMedia

  if (typeof query !== 'function') return 'high'

  return query('(pointer: coarse)').matches ? 'low' : 'ultra'
}

/**
 * With `quality: 'auto'`, the frame time, seconds, of `CLOUD_FRAME_SAMPLES` frames drawn near the clouds (`typicalFrameTime`)
 * clouds (the volume within reach), above which they step down (`CLOUD_ULTRA_RESOLUTION_SCALES` or `CLOUD_LOW_RESOLUTION_SCALES`, then no volume): 50 frames per second.
 */
export const CLOUD_SLOWEST_FRAME_SECONDS = 1 / 50
/**
 * The resolution scales `quality: 'auto'` steps through at ultra, down while frames near the clouds stay too slow and back up
 * while they are quick. At the last one the volume costs a ninth of the first, so it is kept up to `CLOUD_GIVE_UP_FRAME_SECONDS`.
 */
export const CLOUD_ULTRA_RESOLUTION_SCALES: readonly number[] = [0.5, 0.42, 1 / 3, 0.29, 0.25, 0.2, 1 / 6]
/**
 * The resolution scales `quality: 'auto'` steps through at `'high'` and on phones (`'low'`), likewise. Phones give the volume up
 * for frames still over `CLOUD_SLOWEST_FRAME_SECONDS` at the last one, if they are shorter without it.
 */
export const CLOUD_LOW_RESOLUTION_SCALES: readonly number[] = [1 / 3, 0.29, 0.25, 0.2, 1 / 6]
/**
 * The frame time (`typicalFrameTime`), seconds, above which `quality: 'auto'` gives ultra's volume up once it is at the lowest
 * of `CLOUD_ULTRA_RESOLUTION_SCALES`: 25 frames per second. Only then does it draw a few seconds without the volume to compare.
 */
export const CLOUD_GIVE_UP_FRAME_SECONDS = 1 / 25
/**
 * With `quality: 'auto'`, the frame time (`typicalFrameTime`), seconds, under which the clouds try one resolution finer (or their volume
 * again): 55 frames per second, so a display at 60 counts.
 */
export const CLOUD_FAST_FRAME_SECONDS = 1 / 55
/**
 * How many windows of `CLOUD_FRAME_SAMPLES` frames `quality: 'auto'` waits before trying a finer step again after leaving it as
 * too slow (about 30 seconds at 60 frames per second), twice as long after each try that proved slow. Frame times step by the
 * display's refresh, so a quick window cannot tell how much the GPU has to spare: a try is the only way to know.
 */
export const CLOUD_RETRY_WINDOWS = 20
/** How many frames `quality: 'auto'` judges a try of a finer step on: fewer than a window, as a slow try shows. */
export const CLOUD_TRY_SAMPLES = 30
/** How many frames near the clouds `quality: 'auto'` measures before each decision: too slow, quick, or neither. */
export const CLOUD_FRAME_SAMPLES = 90
/**
 * Longer gaps between frames, seconds, are pauses (a hidden tab), not frame times.
 *
 * @internal
 */
export const MEASURED_FRAME_LONGEST_SECONDS = 2

/**
 * The frame time, seconds, `quality: 'auto'` judges a window by: the mean of the sorted `samples` past their slowest
 * twentieth. Dropped frames raise it in step with their share, so it tells a few drops from many, and a hitch does not count.
 *
 * @example
 * import { typicalFrameTime } from '@earthkit/clouds'
 *
 * const seconds = typicalFrameTime([0.016, 0.016, 0.017, 0.033])
 */
export const typicalFrameTime = (sorted: readonly number[]): number => {
  const kept = sorted.length - Math.floor(sorted.length / 20)
  let sum = 0

  for (let index = 0; index < kept; index++) sum += sorted[index]!

  return kept > 0 ? sum / kept : 0
}

/**
 * Whether `samples` frame times (seconds) say the volumetric clouds are too slow: their `typicalFrameTime` is over
 * `CLOUD_SLOWEST_FRAME_SECONDS` (at 60 Hz, a fifth of the frames dropped or more). Shader compiles and the odd hitch do not count.
 *
 * @example
 * import { framesTooSlow } from '@earthkit/clouds'
 *
 * const tooSlow = framesTooSlow([0.016, 0.017, 0.033, 0.016])
 */
export const framesTooSlow = (samples: readonly number[]): boolean => {
  if (samples.length === 0) return false

  return typicalFrameTime([...samples].sort((first, second) => first - second)) > CLOUD_SLOWEST_FRAME_SECONDS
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

/**
 * Checks resolved settings, throwing an error that states the fix.
 *
 * @internal
 */
const checkCloudState = (state: CloudState): CloudState => {
  checkCloudLayer(state)
  checkCloudMotion(state)
  checkCloudFlags(state)

  return state
}

/** Checks the layer's height, thickness, cover and density, throwing an error that states the fix. */
const checkCloudLayer = (state: CloudState): void => {
  const { altitudeMeters, coverage, densityScale } = state

  if (!Number.isFinite(state.thicknessMeters) || state.thicknessMeters < 0 || state.thicknessMeters > 20_000) {
    throw new Error(`Clouds: thicknessMeters must be between 0 (a flat sheet) and 20000, got ${String(state.thicknessMeters)}.`)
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

  if (!(state.showerVisibilityMeters >= 10)) {
    throw new Error(`Clouds: showerVisibilityMeters must be 10 or more (Infinity for no rain shafts), got ${String(state.showerVisibilityMeters)}.`)
  }
}

/** Checks the wind and the weather's and clouds' sizes, throwing an error that states the fix. */
const checkCloudMotion = (state: CloudState): void => {
  const { windMetersPerSecond, windDirectionDegrees, weatherSizeMeters, cloudSizeMeters } = state

  if (!Number.isFinite(windMetersPerSecond)) {
    throw new Error(`Clouds: windMetersPerSecond must be a finite number of metres per second, got ${String(windMetersPerSecond)}.`)
  }

  if (!Number.isFinite(windDirectionDegrees)) {
    throw new Error(`Clouds: windDirectionDegrees must be the degrees the wind blows from, clockwise from north, got ${String(windDirectionDegrees)}.`)
  }

  if (!Number.isFinite(cloudSizeMeters) || cloudSizeMeters < 500) {
    throw new Error(`Clouds: cloudSizeMeters must be at least 500 (single clouds are a few kilometres), got ${String(cloudSizeMeters)}.`)
  }

  if (!Number.isFinite(weatherSizeMeters) || weatherSizeMeters < cloudSizeMeters) {
    throw new Error(
      `Clouds: weatherSizeMeters must be at least cloudSizeMeters (weather systems are hundreds of kilometres), got ${String(weatherSizeMeters)}.`,
    )
  }
}

/** Checks the resolved switches, seed and type, throwing an error that states the fix. */
const checkCloudFlags = (state: CloudState): void => {
  const { seed } = state

  if (typeof state.windFollowsDate !== 'boolean') throw new Error(`Clouds: windFollowsDate must be true or false, got ${String(state.windFollowsDate)}.`)

  if (typeof state.shadows !== 'boolean') throw new Error(`Clouds: shadows must be true or false, got ${String(state.shadows)}.`)

  if (typeof state.overcast !== 'boolean') throw new Error(`Clouds: overcast must be true or false, got ${String(state.overcast)}.`)

  if (!Number.isInteger(seed) || seed < 0 || seed > MAXIMUM_SEED) {
    throw new Error(`Clouds: seed must be an integer from 0 to ${MAXIMUM_SEED}, got ${String(seed)}.`)
  }

  if (state.cloudType !== 'varied' && !(CLOUD_TYPES as readonly string[]).includes(state.cloudType)) {
    throw new Error(`Clouds: cloudType must be 'varied' or one of ${CLOUD_TYPES.map(type => `'${type}'`).join(', ')}, got ${String(state.cloudType)}.`)
  }
}

/** The largest seed: beyond it the noise offsets lose precision and seeds start drawing the same clouds. */
export const MAXIMUM_SEED = 2 ** 31 - 1

/**
 * The volume's state for `Clouds.inspect`: `'flat'` for a layer whose settings ask for none, `'off'` while `'auto'` draws
 * without it, `'generating'` while its noise is generated, `'on'`.
 *
 * @internal
 */
export const cloudVolumeStatus = (hasVolume: boolean, withoutVolume: boolean, noiseReady: boolean): 'off' | 'generating' | 'flat' | 'on' => {
  if (!hasVolume) return 'flat'

  if (withoutVolume) return 'off'

  return noiseReady ? 'on' : 'generating'
}
