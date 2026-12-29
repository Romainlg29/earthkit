import { getTerrestrialDaysSinceJ2000 } from '@earthkit/stars'
import { Matrix3, Vector3 } from 'three'

const DEGREES_TO_RADIANS = Math.PI / 180
const DAYS_PER_JULIAN_CENTURY = 36_525
/** The 13 arguments E1 to E13 of the IAU model: degrees at J2000.0, degrees a day. */
// oxfmt-ignore
const ARGUMENTS = [
  125.045, -0.0529921, 250.089, -0.1059842, 260.008, 13.0120009, 176.625, 13.3407154, 357.529, 0.9856003, 311.589, 26.4057084,
  134.963, 13.064993, 276.617, 0.3287146, 34.226, 1.7484877, 15.134, -0.1589763, 119.743, 0.0036096, 239.961, 0.1643573, 25.053,
  12.9590088,
] as const
/** Per argument: its sine's share of the pole's right ascension, its cosine's of the declination, its sine's of the prime meridian, degrees. */
// oxfmt-ignore
const AMPLITUDES = [
  -3.8787, 1.5419, 3.561, -0.1204, 0.0239, 0.1208, 0.07, -0.0278, -0.0642, -0.0172, 0.0068, 0.0158, 0, 0, 0.0252, 0.0072, -0.0029,
  -0.0066, 0, 0.0009, -0.0047, 0, 0, -0.0046, 0, 0, 0.0028, -0.0052, 0.0008, 0.0052, 0, 0, 0.004, 0, 0, 0.0019, 0.0043, -0.0009,
  -0.0044,
] as const

/** The Moon's pole and prime meridian in the celestial frame, radians. */
interface MoonPole {
  rightAscension: number
  declination: number
  meridian: number
}

const poleScratch: MoonPole = { rightAscension: 0, declination: 0, meridian: 0 }

/** @hot */
const fillPole = (date: Date, target: MoonPole): MoonPole => {
  const days = getTerrestrialDaysSinceJ2000(date)
  const centuries = days / DAYS_PER_JULIAN_CENTURY
  let rightAscension = 269.9949 + 0.0031 * centuries
  let declination = 66.5392 + 0.013 * centuries
  let meridian = 38.3213 + 13.17635815 * days - 1.4e-12 * days * days

  for (let index = 0; index < 13; index++) {
    const argument = (ARGUMENTS[index * 2]! + ARGUMENTS[index * 2 + 1]! * days) * DEGREES_TO_RADIANS
    const sine = Math.sin(argument)

    rightAscension += AMPLITUDES[index * 3]! * sine
    declination += AMPLITUDES[index * 3 + 1]! * Math.cos(argument)
    meridian += AMPLITUDES[index * 3 + 2]! * sine
  }

  target.rightAscension = rightAscension * DEGREES_TO_RADIANS
  target.declination = declination * DEGREES_TO_RADIANS
  target.meridian = (meridian % 360) * DEGREES_TO_RADIANS

  return target
}

/**
 * The rotation from the celestial reference frame (GCRS) to the Moon's own frame, for a date: z along its north pole,
 * x through the prime meridian (the mean sub-Earth point), so selenographic longitude grows to the east. The IAU
 * WGCCRE 2015 model (Archinal et al. 2018), physical libration included; about 150 m on the surface from the
 * mean Earth frame of lunar maps. Writes into `target`.
 *
 * @example
 * ```ts
 * import { getMoonOrientation } from '@earthkit/moon'
 * import { Matrix3, Vector3 } from 'three'
 *
 * // The Moon's north pole, GCRS: the last row of the matrix.
 * const orientation = getMoonOrientation(new Date(), new Matrix3())
 * const pole = new Vector3(0, 0, 1).applyMatrix3(orientation.clone().transpose())
 * ```
 *
 * @hot
 */
export const getMoonOrientation = (date: Date, target: Matrix3): Matrix3 => {
  const { rightAscension, declination, meridian } = fillPole(date, poleScratch)
  // R_z(W) R_x(90° − δ0) R_z(90° + α0), as for every body of the IAU model.
  const sineNode = Math.sin(rightAscension + Math.PI / 2)
  const cosineNode = Math.cos(rightAscension + Math.PI / 2)
  const sineTilt = Math.sin(Math.PI / 2 - declination)
  const cosineTilt = Math.cos(Math.PI / 2 - declination)
  const sineMeridian = Math.sin(meridian)
  const cosineMeridian = Math.cos(meridian)

  return target.set(
    cosineMeridian * cosineNode - sineMeridian * cosineTilt * sineNode,
    cosineMeridian * sineNode + sineMeridian * cosineTilt * cosineNode,
    sineMeridian * sineTilt,
    -sineMeridian * cosineNode - cosineMeridian * cosineTilt * sineNode,
    -sineMeridian * sineNode + cosineMeridian * cosineTilt * cosineNode,
    cosineMeridian * sineTilt,
    sineTilt * sineNode,
    -sineTilt * cosineNode,
    cosineTilt,
  )
}

/** The point of the Moon's surface under an observer: its selenographic longitude (east positive) and latitude. */
export interface Libration {
  longitudeRadians: number
  latitudeRadians: number
}

const orientationScratch = /*#__PURE__*/ new Matrix3()
const towardsObserverScratch = /*#__PURE__*/ new Vector3()

/**
 * The libration: where on the Moon an observer looks, as the selenographic longitude and latitude of the point under
 * them (0, 0 is the mean centre of the near side; up to about ±8° in longitude and ±7° in latitude). Pass the Moon's
 * position relative to the observer in the celestial frame (`getMoonCelestialPosition`, less the observer's own for a
 * topocentric value). Writes into `target`.
 *
 * @example
 * ```ts
 * import { getLibration, getMoonCelestialPosition } from '@earthkit/moon'
 * import { Vector3 } from 'three'
 *
 * const date = new Date()
 * const { longitudeRadians, latitudeRadians } = getLibration(date, getMoonCelestialPosition(date, new Vector3()), { longitudeRadians: 0, latitudeRadians: 0 })
 * ```
 *
 * @hot
 */
export const getLibration = (date: Date, moonFromObserver: Vector3, target: Libration): Libration => {
  const towardsObserver = towardsObserverScratch.copy(moonFromObserver).negate().normalize().applyMatrix3(getMoonOrientation(date, orientationScratch))

  target.longitudeRadians = Math.atan2(towardsObserver.y, towardsObserver.x)
  target.latitudeRadians = Math.asin(Math.min(Math.max(towardsObserver.z, -1), 1))

  return target
}
