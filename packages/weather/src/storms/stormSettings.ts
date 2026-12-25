import { withoutUndefined } from '../precipitation.js'

/** What a `Storm` takes, all optional but its place. Its life follows from its height and its updraft. */
export interface StormSettings {
  /** Where it forms, longitude and latitude in degrees. The wind carries it from there. */
  position: [longitudeDegrees: number, latitudeDegrees: number]
  /**
   * How old it is as it is placed, seconds: 0, the first puff of its tower, to see it grow; 1800 for one at its height; negative
   * for one still to come, which the earth's date brings. Default: 0.
   */
  ageSeconds?: number
  /**
   * How high its tower rises, metres above the ellipsoid: the tropopause, 9000 near the poles to 16 000 in the tropics.
   * The layer must reach it: past 13 000, raise the `thicknessMeters` of `<StormClouds>`. Default: 12 000.
   */
  topMeters?: number
  /** The tower's radius once grown. Default: a quarter of its height, 1500 to 6000. */
  radiusMeters?: number
  /** How fast its air rises, metres a second, over 0 to 60: 10 for a weak storm, 40 for a violent one. The tower's top climbs at half of it. Default: 25. */
  updraftMetersPerSecond?: number
  /** How long it rains and flashes at its height, seconds; `Infinity` for a storm that never dies. Default: 1200. */
  matureSeconds?: number
  /** The most the anvil's radius grows to. Default: 60 000. */
  anvilRadiusMeters?: number
  /** How hard it rains at its height, 0 to 1 (as the layer's `showerVisibilityMeters` says). Default: 1. */
  rain?: number
  /** The wind that carries the storm, metres a second. Default: 8. */
  windMetersPerSecond?: number
  /** How much faster the wind aloft is, metres a second: it blows the anvil and the rain ahead of the tower. Default: 15. */
  windShearMetersPerSecond?: number
  /** The direction both winds blow from, degrees clockwise from north. Default: 270, from the west. */
  windDirectionDegrees?: number
  /** Scales how often it flashes: 1 as a storm of its height does over land, 0 never. At most 60 a minute. Default: 1. */
  lightning?: number
  /** Seeds its flashes. Default: 1. */
  seed?: number
  /**
   * The earth's date at which it is at its `position` and `ageSeconds` old: it then lives by that date alone, and stands still while
   * the date does. Default: the date as it is added, or as either is set, and it lives by the frames too.
   */
  date?: Date | undefined
}

/** A storm's settings with defaults filled in. */
export type ResolvedStormSettings = Readonly<Required<Omit<StormSettings, 'date'>> & Pick<StormSettings, 'date'>>

/** The settings a `Storm` starts from, but for its place and its radius, which follows its height. */
export const STORM_DEFAULTS = {
  ageSeconds: 0,
  topMeters: 12_000,
  updraftMetersPerSecond: 25,
  matureSeconds: 1200,
  anvilRadiusMeters: 60_000,
  rain: 1,
  windMetersPerSecond: 8,
  windShearMetersPerSecond: 15,
  windDirectionDegrees: 270,
  lightning: 1,
  seed: 1,
} as const satisfies Omit<StormSettings, 'position' | 'date'>

/** A tower's radius against its height: a storm 10 km high is a few kilometres across (an estimate). */
const RADIUS_SHARE = 0.25
const SMALLEST_RADIUS_METERS = 1500
const LARGEST_RADIUS_METERS = 6000

/**
 * Throws unless a date is left out or a valid one.
 *
 * @internal
 */
export const checkDate = (owner: string, date: Date | undefined): void => {
  if (date === undefined || (date instanceof Date && Number.isFinite(date.getTime()))) return

  throw new Error(`${owner}: date must be a valid Date, got ${String(date)}.`)
}

/** The range of each number, with what it is for: a value outside throws. */
export const STORM_RANGES: readonly [key: Exclude<keyof StormSettings, 'position' | 'date'>, least: number, most: number, meaning: string][] = [
  ['ageSeconds', -Infinity, Infinity, 'seconds since it formed, negative before'],
  ['topMeters', 2000, 20_000, 'the height of its tower'],
  ['radiusMeters', 500, 30_000, 'the radius of its tower'],
  ['updraftMetersPerSecond', 1, 60, '10 for a weak storm, 40 for a violent one'],
  ['matureSeconds', 0, Infinity, 'Infinity never ends'],
  ['anvilRadiusMeters', 0, 500_000, '0 for no anvil'],
  ['rain', 0, 1, '0 for a dry storm'],
  ['windMetersPerSecond', 0, 100, 'the wind that carries it'],
  ['windShearMetersPerSecond', 0, 100, 'how much faster the wind aloft is'],
  ['windDirectionDegrees', -Infinity, Infinity, 'where the wind blows from, clockwise from north'],
  ['lightning', 0, 10, '1 as a storm of its height, 0 for none'],
]

/**
 * Fills in a storm's defaults and checks its settings, throwing an error that states the fix.
 *
 * @example
 * import { resolveStormSettings } from '@earthkit/weather'
 *
 * const settings = resolveStormSettings({ position: [-97.5, 35.4], topMeters: 14_000 })
 */
export const resolveStormSettings = (settings: StormSettings): ResolvedStormSettings => {
  const given = { ...STORM_DEFAULTS, ...withoutUndefined(settings) }
  const radiusMeters = given.radiusMeters ?? Math.min(Math.max(given.topMeters * RADIUS_SHARE, SMALLEST_RADIUS_METERS), LARGEST_RADIUS_METERS)
  const resolved = { ...given, radiusMeters } as ResolvedStormSettings
  const { position, seed } = resolved

  if (!(Array.isArray(position) && Number.isFinite(position[0]) && Number.isFinite(position[1]) && Math.abs(position[1]) <= 90)) {
    throw new Error(`Storm: position must be [longitudeDegrees, latitudeDegrees], got ${JSON.stringify(position)}.`)
  }

  for (const [key, least, most, meaning] of STORM_RANGES) {
    const value = resolved[key]
    const isInRange = value >= least && value <= most && (Number.isFinite(value) || key === 'matureSeconds')

    if (!isInRange) throw new Error(`Storm: ${key} must be a number from ${least} to ${most} (${meaning}), got ${String(value)}.`)
  }

  checkDate('Storm', resolved.date)

  if (!Number.isInteger(seed)) throw new Error(`Storm: seed must be a whole number, got ${String(seed)}.`)

  return { ...resolved, position: [position[0], position[1]] }
}
