import { MathUtils } from 'three'

import { StormJourney } from '../storms/stormJourney.js'
import { STORM_RANGES, type StormSettings } from '../storms/stormSettings.js'
import { resolveFrontSettings, type FrontSettings } from './frontSettings.js'

/** The most storms a `StormClouds` layer draws at once: a line longer than they reach has gaps no one sees. */
const MOST_STORMS = 8
const GROWN_SECONDS = 2400
/** Eight broad towers that run together into a wall: any farther apart, they stood like the piers of a bridge. */
const DEFAULT_LENGTH_METERS = 63_000
const DEFAULT_SPACING_METERS = 9000
const DEFAULT_RADIUS_METERS = 6500

/** What a line of storms takes: a front's settings but its kind, and those of its storms that are not their place or their wind. */
export interface SquallLineSettings
  extends
    Omit<FrontSettings, 'kind' | 'lengthMeters'>,
    Omit<StormSettings, 'position' | 'windMetersPerSecond' | 'windDirectionDegrees' | 'ageSeconds' | 'radiusMeters'> {
  /** How far apart its storms are, metres; wider when the line is too long for 8 of them. Default: 9000. */
  spacingMeters?: number
  /** How long the line is, metres, `position` at its middle. Default: 63 000. */
  lengthMeters?: number
  /** The radius of its towers, about, metres. Default: 6500. */
  radiusMeters?: number
  /**
   * How old its youngest storm is, seconds; the others are up to twenty minutes older. With a `date`, at that date: more to show the
   * front long before it. Default: 2400, all of them grown.
   */
  ageSeconds?: number
}

/**
 * The storms of a squall line along a cold front, one `Storm` each: a wall of towers moving with the front, no two the same
 * height or age, each kept up by the front (`matureSeconds: Infinity` unless given). In React, `<SquallLine>`.
 *
 * @example
 * import { StormClouds } from '@earthkit/clouds'
 * import { squallLine, Storm } from '@earthkit/weather'
 *
 * const stormClouds = new StormClouds()
 *
 * earth.addPlugin(stormClouds)
 * for (const storm of squallLine({ position: [2.35, 48.85], headingDegrees: 110 })) earth.addPlugin(new Storm(stormClouds, storm))
 */
export const squallLine = ({
  position,
  date,
  headingDegrees,
  speedMetersPerSecond,
  lengthMeters = DEFAULT_LENGTH_METERS,
  spacingMeters = DEFAULT_SPACING_METERS,
  ageSeconds = GROWN_SECONDS,
  topMeters = 12_000,
  radiusMeters = DEFAULT_RADIUS_METERS,
  seed = 1,
  matureSeconds = Infinity,
  ...storm
}: SquallLineSettings): StormSettings[] => {
  const front = resolveFrontSettings({ position, date, headingDegrees, speedMetersPerSecond, lengthMeters })

  if (!(spacingMeters > 0)) throw new Error(`squallLine: spacingMeters must be over 0, got ${String(spacingMeters)}.`)

  if (!Number.isFinite(front.lengthMeters)) throw new Error(`squallLine: lengthMeters must be a number of metres, got ${String(lengthMeters)}.`)

  const count = Math.min(Math.floor(front.lengthMeters / spacingMeters) + 1, MOST_STORMS)
  const apart = Math.max(spacingMeters, count === MOST_STORMS ? front.lengthMeters / (MOST_STORMS - 1) : 0)
  const place = new StormJourney()

  place.startAt(front.position)

  return Array.from({ length: count }, (_none, index) => {
    const [aside, ahead, height, age] = [0, 1, 2, 3].map(draw => scattered(seed * 64 + index * 4 + draw)) as [number, number, number, number]

    // Along the line, to its right, then a little off it: a front is no ruler.
    place.startAt(front.position)
    place.travel((index - (count - 1) / 2 + (aside - 0.5) * 0.4) * apart, front.headingDegrees + 90)
    // Square to the line where it is: north turns along it.
    const heading = place.windDirectionDegrees - 270

    place.startAgainHere()
    place.travel((ahead - 0.5) * 0.4 * apart, heading)

    return {
      ...storm,
      matureSeconds,
      position: [MathUtils.radToDeg(place.longitude), MathUtils.radToDeg(place.latitude)],
      date: front.date,
      windMetersPerSecond: front.speedMetersPerSecond,
      windDirectionDegrees: MathUtils.euclideanModulo(heading + 180, 360),
      topMeters: inRange('topMeters', topMeters, 0.85 + 0.15 * height),
      radiusMeters: inRange('radiusMeters', radiusMeters, 0.8 + 0.4 * aside),
      ageSeconds: ageSeconds + age * 1200,
      seed: seed * MOST_STORMS + index,
    }
  })
}

/** A storm's own share of a size given for the line, as far as a `Storm` takes it; one out of range stays so, for its error to name. */
const inRange = (key: 'topMeters' | 'radiusMeters', value: number, share: number): number => {
  const [, least, most] = STORM_RANGES.find(([name]) => name === key)!

  return value >= least && value <= most ? Math.min(Math.max(value * share, least), most) : value
}

/** A number from 0 to 1 for a whole number, the same each time. */
const scattered = (index: number): number => {
  const mixed = Math.imul(index ^ (index >>> 15), 0x2c1b3c6d)

  return (Math.imul(mixed ^ (mixed >>> 12), 0x297a2d39) >>> 0) / 2 ** 32
}
