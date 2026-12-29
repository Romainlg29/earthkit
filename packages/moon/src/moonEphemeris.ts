import {
  getCelestialToTerrestrialMatrix,
  getMeanEclipticToCelestialMatrix,
  getTerrestrialDaysSinceJ2000,
  type CelestialToTerrestrialOptions,
} from '@earthkit/stars'
import { Matrix3, type Vector3 } from 'three'

import { LATITUDE_TERMS, LONGITUDE_DISTANCE_TERMS } from './moonTerms.js'

const DAYS_PER_JULIAN_CENTURY = 36_525
const DEGREES_TO_RADIANS = Math.PI / 180
const TURN_DEGREES = 360

/** The Moon's geocentric place in the mean ecliptic and equinox of date: longitude in [0, 2π). */
export interface MoonEclipticPlace {
  longitudeRadians: number
  latitudeRadians: number
  distanceKilometers: number
}

/** Simon et al. (1994)'s fundamental arguments: degrees, then degrees per century to the 1st to 4th power. */
const MEAN_LONGITUDE = [218.31665436, 481_267.88123421, -0.0015786, 1 / 538_841, -1 / 65_194_000] as const
const ELONGATION = [297.8501921, 445_267.1114034, -0.0018819, 1 / 545_868, 1 / 113_065_000] as const
const SUN_ANOMALY = [357.5291092, 35_999.0502909, -0.0001536, 1 / 24_490_000, 0] as const
const MOON_ANOMALY = [134.9633964, 477_198.8675055, 0.0087414, 1 / 69_699, -1 / 14_712_000] as const
const FROM_NODE = [93.272095, 483_202.0175233, -0.0036539, 1 / 3_526_000, 1 / 863_310_000] as const

/** A polynomial argument at a time in centuries, folded into one turn, as radians. */
const angleOf = (centuries: number, terms: readonly [number, number, number, number, number]): number => {
  const [constant, linear, quadratic, cubic, quartic] = terms

  return ((constant + (linear + (quadratic + (cubic + quartic * centuries) * centuries) * centuries) * centuries) % TURN_DEGREES) * DEGREES_TO_RADIANS
}

/** The E factor of a term: the Earth's orbit's eccentricity's decrease, once per multiple of the sun's anomaly. */
const eccentricityFactor = (sunAnomalyMultiple: number, factor: number): number => {
  const multiple = Math.abs(sunAnomalyMultiple)

  if (multiple === 1) return factor

  return multiple === 2 ? factor * factor : 1
}

/**
 * The Moon's geocentric place for a date, in the mean ecliptic and equinox of date: Meeus' series (Astronomical
 * Algorithms ch. 47, from ELP-2000/82) with Simon et al. (1994)'s arguments, as ERFA's moon98. Within 3″ RMS of
 * ELP/MPP02 from 1950 to 2100, 18″ at worst. The light-time to the Moon (about 0.7″) is left out. Writes into `target`.
 *
 * @example
 * ```ts
 * import { getMoonEclipticPlace } from '@earthkit/moon'
 *
 * const { longitudeRadians, distanceKilometers } = getMoonEclipticPlace(new Date(), { longitudeRadians: 0, latitudeRadians: 0, distanceKilometers: 0 })
 * ```
 *
 * @hot
 */
export const getMoonEclipticPlace = (date: Date, target: MoonEclipticPlace): MoonEclipticPlace => {
  const centuries = getTerrestrialDaysSinceJ2000(date) / DAYS_PER_JULIAN_CENTURY
  const meanLongitude = angleOf(centuries, MEAN_LONGITUDE)
  const elongation = angleOf(centuries, ELONGATION)
  const sunAnomaly = angleOf(centuries, SUN_ANOMALY)
  const moonAnomaly = angleOf(centuries, MOON_ANOMALY)
  const fromNode = angleOf(centuries, FROM_NODE)
  // Meeus' A1 (Venus), A2 (Jupiter) and A3 (the Moon's sidereal motion in longitude).
  const venus = (119.75 + 131.849 * centuries) * DEGREES_TO_RADIANS
  const jupiter = (53.09 + 479_264.29 * centuries) * DEGREES_TO_RADIANS
  const sidereal = (313.45 + 481_266.484 * centuries) * DEGREES_TO_RADIANS
  const factor = 1 + (-0.002516 - 0.0000074 * centuries) * centuries
  let longitude = 0.003958 * Math.sin(venus) + 0.001962 * Math.sin(meanLongitude - fromNode) + 0.000318 * Math.sin(jupiter)
  let distance = 0
  let latitude =
    -0.002235 * Math.sin(meanLongitude) +
    0.000382 * Math.sin(sidereal) +
    0.000175 * Math.sin(venus - fromNode) +
    0.000175 * Math.sin(venus + fromNode) +
    0.000127 * Math.sin(meanLongitude - moonAnomaly) -
    0.000115 * Math.sin(meanLongitude + moonAnomaly)

  // Summed from the smallest terms up, as ERFA does.
  for (let term = LONGITUDE_DISTANCE_TERMS.length - 6; term >= 0; term -= 6) {
    const sunMultiple = LONGITUDE_DISTANCE_TERMS[term + 1]!
    const argument =
      LONGITUDE_DISTANCE_TERMS[term]! * elongation +
      sunMultiple * sunAnomaly +
      LONGITUDE_DISTANCE_TERMS[term + 2]! * moonAnomaly +
      LONGITUDE_DISTANCE_TERMS[term + 3]! * fromNode
    const scale = eccentricityFactor(sunMultiple, factor)

    longitude += LONGITUDE_DISTANCE_TERMS[term + 4]! * Math.sin(argument) * scale
    distance += LONGITUDE_DISTANCE_TERMS[term + 5]! * Math.cos(argument) * scale
  }

  for (let term = LATITUDE_TERMS.length - 5; term >= 0; term -= 5) {
    const sunMultiple = LATITUDE_TERMS[term + 1]!
    const argument =
      LATITUDE_TERMS[term]! * elongation + sunMultiple * sunAnomaly + LATITUDE_TERMS[term + 2]! * moonAnomaly + LATITUDE_TERMS[term + 3]! * fromNode

    latitude += LATITUDE_TERMS[term + 4]! * Math.sin(argument) * eccentricityFactor(sunMultiple, factor)
  }

  const turns = (meanLongitude + longitude * DEGREES_TO_RADIANS) / (2 * Math.PI)

  target.longitudeRadians = (turns - Math.floor(turns)) * 2 * Math.PI
  target.latitudeRadians = latitude * DEGREES_TO_RADIANS
  // The series gives metres.
  target.distanceKilometers = (385_000_560 + distance) / 1000

  return target
}

const placeScratch: MoonEclipticPlace = { longitudeRadians: 0, latitudeRadians: 0, distanceKilometers: 0 }
const eclipticScratch = /*#__PURE__*/ new Matrix3()
const terrestrialScratch = /*#__PURE__*/ new Matrix3()

/**
 * The Moon's geometric position relative to the Earth's centre in the celestial reference frame (GCRS), kilometres: the
 * ecliptic place turned by the IAU 2006 precession, as ERFA's moon98. Writes into `target`.
 *
 * @example
 * ```ts
 * import { getMoonCelestialPosition } from '@earthkit/moon'
 * import { Vector3 } from 'three'
 *
 * const kilometres = getMoonCelestialPosition(new Date(), new Vector3())
 * ```
 *
 * @hot
 */
export const getMoonCelestialPosition = (date: Date, target: Vector3): Vector3 => {
  const { longitudeRadians, latitudeRadians, distanceKilometers } = getMoonEclipticPlace(date, placeScratch)
  const across = Math.cos(latitudeRadians) * distanceKilometers

  return target
    .set(across * Math.cos(longitudeRadians), across * Math.sin(longitudeRadians), Math.sin(latitudeRadians) * distanceKilometers)
    .applyMatrix3(getMeanEclipticToCelestialMatrix(date, eclipticScratch))
}

/**
 * The Moon's position relative to the Earth's centre in the earth's frame (ECEF), kilometres: `getMoonCelestialPosition`
 * turned by the Earth's orientation (precession, nutation and rotation, `@earthkit/stars`). Polar motion is left out.
 * Writes into `target`.
 *
 * @example
 * ```ts
 * import { getMoonTerrestrialPosition } from '@earthkit/moon'
 * import { Vector3 } from 'three'
 *
 * const towardsMoon = getMoonTerrestrialPosition(new Date(), new Vector3()).normalize()
 * ```
 *
 * @hot
 */
export const getMoonTerrestrialPosition = (date: Date, target: Vector3, options?: CelestialToTerrestrialOptions): Vector3 => {
  return getMoonCelestialPosition(date, target).applyMatrix3(getCelestialToTerrestrialMatrix(date, terrestrialScratch, options))
}
