/** What falls: drops that streak, or flakes that drift. */
export type PrecipitationKind = 'rain' | 'snow'

/** What the `Precipitation` effect (`@earthkit/weather/effects`) takes. */
export interface PrecipitationSettings {
  /** `'rain'` or `'snow'`. Default: `'rain'`. */
  kind?: PrecipitationKind
  /**
   * How hard it falls, millimetres of water per hour, 0 to 100: about 1 is light rain, 4 moderate, 10 or more heavy; snow
   * counts as its melted water (1 mm/h of water is about 1 cm of snow an hour). 0 draws nothing and registers no pass.
   * Default: 4.
   */
  millimetersPerHour?: number
  /** Wind speed, m/s: slants and carries the drops. Default: 0. */
  windSpeedMetersPerSecond?: number
  /** The direction the wind blows from, degrees clockwise from north. Default: 270 (westerly). */
  windDirectionDegrees?: number
  /**
   * The clouds' base above the ellipsoid, metres: nothing falls above it, so the effect fades as the camera climbs into or
   * over the clouds. Never above `PRECIPITATION_MAXIMUM_HEIGHT_METERS` (10 km), so the globe seen from far off shows
   * none. Default: Infinity (that limit).
   */
  ceilingMeters?: number
  /** Scales how opaque the drops or flakes are: 0 hides them, over 1 for a stylised look. Default: 1. */
  intensity?: number
}

/** The settings a `Precipitation` effect starts from. */
export const PRECIPITATION_DEFAULTS: Readonly<Required<PrecipitationSettings>> = {
  kind: 'rain',
  millimetersPerHour: 4,
  windSpeedMetersPerSecond: 0,
  windDirectionDegrees: 270,
  ceilingMeters: Infinity,
  intensity: 1,
}

/** How each kind looks and moves. */
export interface PrecipitationAppearance {
  /** Speed of fall, m/s: raindrops of 1 to 2 mm fall at 4 to 6.5 m/s, snowflakes at about 1 m/s. */
  fallSpeedMetersPerSecond: number
  /** A large drop's or flake's apparent radius, metres (most are smaller): thinner than a pixel, it fades rather than flickers. */
  radiusMeters: number
  /** Exposure time of the streaks, seconds: a drop is drawn as the path it covers in that time. */
  streakSeconds: number
  /** How far a flake sways from side to side as it falls, metres; 0 for rain. */
  swayMeters: number
  /** How opaque a drop or flake is at its centre, 0 to 1, before `intensity`. */
  opacity: number
  /** The share of light a drop or flake sends back, 0 to 1. */
  albedo: number
  /** Henyey-Greenstein asymmetry of the sunlight it scatters: drops shine towards the sun, flakes less. */
  asymmetry: number
  /** The rate, mm/h, at which half the places a drop or flake can be hold one: lower is denser at a light rate. */
  halfDensityMillimetersPerHour: number
}

/** The look of rain and snow. */
export const PRECIPITATION_APPEARANCES: Readonly<Record<PrecipitationKind, Readonly<PrecipitationAppearance>>> = {
  rain: {
    fallSpeedMetersPerSecond: 6,
    radiusMeters: 0.0015,
    streakSeconds: 0.035,
    swayMeters: 0,
    opacity: 0.85,
    albedo: 0.7,
    asymmetry: 0.7,
    halfDensityMillimetersPerHour: 3,
  },
  snow: {
    fallSpeedMetersPerSecond: 1,
    radiusMeters: 0.009,
    streakSeconds: 0.004,
    swayMeters: 0.04,
    opacity: 1,
    albedo: 0.9,
    asymmetry: 0.2,
    halfDensityMillimetersPerHour: 0.8,
  },
}

/**
 * The share of the places a drop or flake can be that hold one at a rate: half at `halfDensityMillimetersPerHour`, nearing
 * all in a downpour.
 *
 * @example
 * import { precipitationDensity } from '@earthkit/weather'
 *
 * const share = precipitationDensity('rain', 4)
 */
export const precipitationDensity = (kind: PrecipitationKind, millimetersPerHour: number): number => {
  const half = PRECIPITATION_APPEARANCES[kind].halfDensityMillimetersPerHour

  return millimetersPerHour <= 0 ? 0 : millimetersPerHour / (millimetersPerHour + half)
}

/**
 * Resolves settings against the defaults, throwing an error that states the fix on a value out of range.
 *
 * @example
 * import { resolvePrecipitationSettings } from '@earthkit/weather'
 *
 * const settings = resolvePrecipitationSettings({ kind: 'snow', millimetersPerHour: 1.5 })
 */
export const resolvePrecipitationSettings = (settings: PrecipitationSettings = {}): Required<PrecipitationSettings> => {
  const resolved = { ...PRECIPITATION_DEFAULTS, ...withoutUndefined(settings) }

  if (!Object.hasOwn(PRECIPITATION_APPEARANCES, resolved.kind)) throw new Error(`Precipitation: unknown kind '${String(resolved.kind)}'; use 'rain' or 'snow'.`)

  if (!(Number.isFinite(resolved.millimetersPerHour) && resolved.millimetersPerHour >= 0 && resolved.millimetersPerHour <= 100)) {
    throw new Error(`Precipitation: millimetersPerHour must be between 0 (none) and 100, got ${String(resolved.millimetersPerHour)}.`)
  }

  if (!(Number.isFinite(resolved.windSpeedMetersPerSecond) && resolved.windSpeedMetersPerSecond >= 0)) {
    throw new Error(`Precipitation: windSpeedMetersPerSecond must be 0 or more, got ${String(resolved.windSpeedMetersPerSecond)}.`)
  }

  if (!Number.isFinite(resolved.windDirectionDegrees)) {
    throw new Error(`Precipitation: windDirectionDegrees must be a finite number (270: from the west), got ${String(resolved.windDirectionDegrees)}.`)
  }

  if (Number.isNaN(resolved.ceilingMeters)) throw new Error('Precipitation: ceilingMeters must be a number (Infinity for no ceiling), got NaN.')

  if (!(Number.isFinite(resolved.intensity) && resolved.intensity >= 0)) {
    throw new Error(`Precipitation: intensity must be 0 or more (1 is the default), got ${String(resolved.intensity)}.`)
  }

  return resolved
}

/**
 * Internal: the settings without the keys set to undefined, so that spreading them leaves the values they would override.
 *
 * @example
 * // no-check
 * // Usage sketch: const resolved = { ...DEFAULTS, ...withoutUndefined(settings) }
 */
export const withoutUndefined = <Settings extends object>(settings: Settings): Partial<Settings> => {
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)) as Partial<Settings>
}
