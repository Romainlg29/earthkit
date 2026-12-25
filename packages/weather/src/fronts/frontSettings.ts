import { withoutUndefined } from '../precipitation.js'
import { checkDate } from '../storms/stormSettings.js'

/** A cold front, cold air driving under the warm, or a warm one, warm air sliding up over the cold. */
export type FrontKind = 'cold' | 'warm'

/** Where a front is and how it moves. */
export interface FrontSettings {
  /** A point of the front where it crosses the ground, longitude and latitude in degrees, at `date`. */
  position: [longitudeDegrees: number, latitudeDegrees: number]
  /**
   * The earth's date at which it is there. Give it to all the parts of a front, and they are together whenever each is added or
   * changed, moving by the date alone. Default: the date as each part is added or its `position` set; it then moves by the frames too.
   */
  date?: Date | undefined
  /** Which it is. Default: `'cold'`. */
  kind?: FrontKind
  /** The way it moves, square to it, degrees clockwise from north. Default: 90, east. */
  headingDegrees?: number
  /** How fast it moves, metres a second. Default: 12 for a cold front, 7 for a warm one. */
  speedMetersPerSecond?: number
  /** How long it is, metres, `position` at its middle. Default: 1 500 000. */
  lengthMeters?: number
}

/** A front's settings with defaults filled in. */
export type ResolvedFrontSettings = Readonly<Required<Omit<FrontSettings, 'date'>> & Pick<FrontSettings, 'date'>>

/** A cold front runs down a warm one: the usual speeds, 40 and 25 km/h. */
const SPEEDS = { cold: 12, warm: 7 } as const

/**
 * Fills in a front's defaults and checks its settings, throwing an error that states the fix.
 *
 * @example
 * import { resolveFrontSettings } from '@earthkit/weather'
 *
 * const front = resolveFrontSettings({ position: [2.35, 48.85], kind: 'warm' })
 */
export const resolveFrontSettings = (settings: FrontSettings): ResolvedFrontSettings => {
  const { kind = 'cold', position, ...given } = withoutUndefined(settings) as FrontSettings

  if (kind !== 'cold' && kind !== 'warm') throw new Error(`Front: kind must be 'cold' or 'warm', got ${String(kind)}.`)

  if (!(Array.isArray(position) && Number.isFinite(position[0]) && Number.isFinite(position[1]) && Math.abs(position[1]) <= 90)) {
    throw new Error(`Front: position must be [longitudeDegrees, latitudeDegrees], got ${JSON.stringify(position)}.`)
  }

  const resolved = { headingDegrees: 90, speedMetersPerSecond: SPEEDS[kind], lengthMeters: 1_500_000, ...given }
  const { headingDegrees, speedMetersPerSecond, lengthMeters } = resolved

  if (!Number.isFinite(headingDegrees)) throw new Error(`Front: headingDegrees must be a number, clockwise from north, got ${String(headingDegrees)}.`)

  if (!(speedMetersPerSecond >= 0 && speedMetersPerSecond <= 50)) {
    throw new Error(`Front: speedMetersPerSecond must be from 0 (standing still) to 50, got ${String(speedMetersPerSecond)}.`)
  }

  checkDate('Front', given.date)

  if (!(lengthMeters > 0)) throw new Error(`Front: lengthMeters must be over 0, got ${String(lengthMeters)}.`)

  return { ...resolved, kind, position: [position[0], position[1]] }
}
