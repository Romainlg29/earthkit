import type { ResolvedStormSettings } from './stormSettings.js'

/** The stages of a storm's life (Byers and Braham 1949): before it, its tower rising, raining, fading, its anvil alone, and after it. */
export type StormStage = 'forming' | 'cumulus' | 'mature' | 'dissipating' | 'anvil' | 'over'

/** A storm at one age, as `stormAtAge` finds it. */
export interface StormAtAge {
  stage: StormStage
  /** How much of its tower is left, 0 to 1. */
  strength: number
  radiusMeters: number
  /** Its tower's top now, metres above the ellipsoid, past `topMeters` while its updraft overshoots. */
  topMeters: number
  anvilRadiusMeters: number
  /** Above the ellipsoid. */
  anvilTopMeters: number
  /** 0 while there is none. */
  anvilThicknessMeters: number
  anvilDriftMeters: number
  /** How hard it rains, 0 to 1. */
  rain: number
  rainDriftMeters: number
  /** How far its air has risen since it formed. */
  billowRiseMeters: number
  /** At most 60. */
  flashesPerMinute: number
}

/** A tower's top climbs at half the speed of the air in it (Scorer 1957). */
const RISE_SHARE = 0.5
/** The least of its height a tower rises, metres, whatever its base. */
const SHORTEST_RISE_METERS = 500
/** The first puff firms up over this long, and is this share of the tower's full radius. */
const FORMING_SECONDS = 300
const FIRST_RADIUS_SHARE = 0.4
const DISSIPATING_SECONDS = 1800
/** An anvil outlives its storm by about an hour (an estimate). */
const ANVIL_FADE_SECONDS = 3600
/** The outflow under the tropopause spreads as a gravity current of about 10 m/s (an estimate). */
const ANVIL_SPREAD_METERS_PER_SECOND = 10
/** It starts inside the tower, once that overshoots, and thickens over this long: sooner, it was a disc floating over the tower. */
const FIRST_ANVIL_SHARE = 0.5
const ANVIL_ONSET_SECONDS = 600
const ANVIL_THICKNESS_SHARE = 0.2
const THICKEST_ANVIL_METERS = 2500
/** The buoyancy frequency of the lower stratosphere, per second: air carried into it at w rises w over this before it turns back. */
const STRATOSPHERE_FREQUENCY = 0.02
/** The rain starts over this long as the tower nears its top. */
const RAIN_ONSET_SECONDS = 180

/** @internal */
export const MOST_STORM_FLASHES_PER_MINUTE = 60
/** How fast a large drop falls, metres a second. */
const DROP_FALL_METERS_PER_SECOND = 8

const clamp = (value: number): number => Math.min(Math.max(value, 0), 1)

/**
 * A storm to fill with `stormAtAge`, once, then again each frame.
 *
 * @example
 * import { createStormAtAge } from '@earthkit/weather'
 *
 * const storm = createStormAtAge()
 */
export const createStormAtAge = (): StormAtAge => ({
  stage: 'forming',
  strength: 0,
  radiusMeters: 0,
  topMeters: 0,
  anvilRadiusMeters: 0,
  anvilTopMeters: 0,
  anvilThicknessMeters: 0,
  anvilDriftMeters: 0,
  rain: 0,
  rainDriftMeters: 0,
  billowRiseMeters: 0,
  flashesPerMinute: 0,
})

/**
 * What a storm over a base at `baseMeters` is `ageSeconds` after it formed, written to `target` and returned: its tower
 * rises, it rains and flashes for `matureSeconds`, then fades over half an hour while its anvil spreads on and thins out
 * within an hour. The same age always gives the same storm.
 *
 * @example
 * import { createStormAtAge, resolveStormSettings, stormAtAge } from '@earthkit/weather'
 *
 * const settings = resolveStormSettings({ position: [-97.5, 35.4] })
 * const { stage, topMeters } = stormAtAge(settings, 1000, 1800, createStormAtAge()) // half an hour old
 *
 * @hot
 */
export const stormAtAge = (settings: ResolvedStormSettings, baseMeters: number, ageSeconds: number, target: StormAtAge): StormAtAge => {
  const { topMeters, updraftMetersPerSecond, matureSeconds, windShearMetersPerSecond } = settings
  const heightMeters = Math.max(topMeters - baseMeters, SHORTEST_RISE_METERS)
  const riseSeconds = heightMeters / (RISE_SHARE * updraftMetersPerSecond)
  const fadeStart = riseSeconds + matureSeconds
  const fadeEnd = fadeStart + DISSIPATING_SECONDS
  const growth = clamp(ageSeconds / riseSeconds)
  const left = 1 - clamp((ageSeconds - fadeStart) / DISSIPATING_SECONDS)
  // The downdraft takes the rain over before it takes the tower.
  const onsetSeconds = Math.min(RAIN_ONSET_SECONDS, riseSeconds)
  // No harder than the tower is there: a low one with a strong updraft tops out before it has firmed up.
  const raining = clamp((ageSeconds - riseSeconds + onsetSeconds) / onsetSeconds) * left * left * clamp(ageSeconds / FORMING_SECONDS)
  const aloftSeconds = Math.max(ageSeconds - riseSeconds, 0)
  const updraft = updraftMetersPerSecond * left

  target.stage = stageAt(ageSeconds, riseSeconds, fadeStart, settings.anvilRadiusMeters > 0 ? fadeEnd + ANVIL_FADE_SECONDS : fadeEnd)
  target.strength = clamp(ageSeconds / FORMING_SECONDS) * left
  target.radiusMeters = settings.radiusMeters * (FIRST_RADIUS_SHARE + (1 - FIRST_RADIUS_SHARE) * growth)
  // Overshooting as the updraft arrives there, and sinking back with it.
  target.topMeters = baseMeters + heightMeters * growth + (updraft / STRATOSPHERE_FREQUENCY) * clamp(aloftSeconds / RAIN_ONSET_SECONDS)
  target.rain = settings.rain * raining
  // The wind past the storm grows with the height: halfway up, where its rain starts, a drop drifts this far as it falls.
  target.rainDriftMeters = (windShearMetersPerSecond * heightMeters) / (8 * DROP_FALL_METERS_PER_SECOND)
  target.billowRiseMeters = RISE_SHARE * updraftMetersPerSecond * Math.max(Math.min(ageSeconds, fadeEnd), 0)
  target.flashesPerMinute = Math.min(settings.lightning * flashesPerMinute(topMeters), MOST_STORM_FLASHES_PER_MINUTE) * raining

  const fade = 1 - clamp((ageSeconds - fadeEnd) / ANVIL_FADE_SECONDS)
  const spreadSeconds = Math.max(Math.min(ageSeconds, fadeEnd) - riseSeconds - RAIN_ONSET_SECONDS, 0)

  target.anvilRadiusMeters =
    spreadSeconds > 0 ? Math.min(settings.radiusMeters * FIRST_ANVIL_SHARE + ANVIL_SPREAD_METERS_PER_SECOND * spreadSeconds, settings.anvilRadiusMeters) : 0
  // Never blown off the tower that feeds it.
  target.anvilDriftMeters = Math.min(windShearMetersPerSecond * Math.max(aloftSeconds - RAIN_ONSET_SECONDS, 0), target.anvilRadiusMeters / 2)
  target.anvilTopMeters = baseMeters + heightMeters
  target.anvilThicknessMeters =
    target.anvilRadiusMeters === 0
      ? 0
      : Math.min(ANVIL_THICKNESS_SHARE * heightMeters, THICKEST_ANVIL_METERS) * clamp(spreadSeconds / ANVIL_ONSET_SECONDS) * fade

  return target
}

/**
 * The highest a storm's top overshoots to, metres above the ellipsoid.
 *
 * @internal
 */
export const stormPeakMeters = ({ topMeters, updraftMetersPerSecond }: ResolvedStormSettings, baseMeters: number): number =>
  baseMeters + Math.max(topMeters - baseMeters, SHORTEST_RISE_METERS) + updraftMetersPerSecond / STRATOSPHERE_FREQUENCY

/** How often a storm this high flashes over land, a minute (Price and Rind 1992): 0.5 at 7 km, 7 at 12 km. @hot */
const flashesPerMinute = (topMeters: number): number => 3.44e-5 * (topMeters / 1000) ** 4.9

/** @hot */
const stageAt = (ageSeconds: number, riseSeconds: number, fadeStart: number, end: number): StormStage => {
  if (ageSeconds < 0) return 'forming'

  if (ageSeconds < riseSeconds) return 'cumulus'

  if (ageSeconds < fadeStart) return 'mature'

  if (ageSeconds >= end) return 'over'

  return ageSeconds < fadeStart + DISSIPATING_SECONDS ? 'dissipating' : 'anvil'
}
