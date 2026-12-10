import { Vector3 } from 'three'

// Low-precision solar ephemeris, accurate to about 0.01° between 1950 and 2050:
// - Sun position: Astronomical Almanac, "Low precision formulas for the Sun" (section C).
// - Earth rotation: Greenwich mean sidereal time, IAU 1982 (Meeus, Astronomical Algorithms, eq. 12.4).
// - Moon position: Astronomical Almanac, "Low precision formulas for the Moon" (section D), about 0.3° in
//   longitude, 0.2° in latitude and 0.2 % in distance.
// Nutation, polar motion and the difference between UT1, UTC and TT are ignored: each is below 0.005°.

const MILLISECONDS_PER_DAY = 86_400_000
/** Julian date of the Unix epoch, 1970-01-01T00:00Z. */
const JULIAN_DATE_UNIX_EPOCH = 2_440_587.5
/** Julian date of the J2000.0 epoch, 2000-01-01T12:00 (TT, taken here as UTC). */
const JULIAN_DATE_J2000 = 2_451_545
const DAYS_PER_JULIAN_CENTURY = 36_525
const RADIANS_PER_DEGREE = Math.PI / 180

/**
 * Julian date (fractional days since noon UTC, 1 January 4713 BC) of a date.
 *
 * @example
 * ```ts
 * import { getJulianDate } from '@earthkit/globe/atmosphere'
 *
 * const julianDate = getJulianDate(new Date('2000-01-01T12:00:00Z')) // 2451545
 * ```
 */
export const getJulianDate = (date: Date): number => {
  return date.getTime() / MILLISECONDS_PER_DAY + JULIAN_DATE_UNIX_EPOCH
}

/** Days since J2000.0. */
const getDaysSinceJ2000 = (date: Date): number => {
  return getJulianDate(date) - JULIAN_DATE_J2000
}

const wrapDegrees = (degrees: number): number => {
  return ((degrees % 360) + 360) % 360
}

/** The sun's apparent ecliptic longitude, the obliquity of the ecliptic and the Earth-sun distance. */
export interface SunEclipticCoordinates {
  eclipticLongitudeRadians: number
  obliquityRadians: number
  distanceAstronomicalUnits: number
}

/**
 * The sun's ecliptic coordinates for a date. Writes into `target` (allocation-free when one is passed).
 *
 * @example
 * ```ts
 * import { getSunEclipticCoordinates, type SunEclipticCoordinates } from '@earthkit/globe/atmosphere'
 *
 * const reused: SunEclipticCoordinates = { eclipticLongitudeRadians: 0, obliquityRadians: 0, distanceAstronomicalUnits: 0 }
 * const sun = getSunEclipticCoordinates(new Date(), reused)
 * ```
 */
export const getSunEclipticCoordinates = (
  date: Date,
  target: SunEclipticCoordinates = { eclipticLongitudeRadians: 0, obliquityRadians: 0, distanceAstronomicalUnits: 0 },
): SunEclipticCoordinates => {
  const days = getDaysSinceJ2000(date)
  const meanLongitudeDegrees = 280.46 + 0.9856474 * days
  const meanAnomaly = wrapDegrees(357.528 + 0.9856003 * days) * RADIANS_PER_DEGREE
  const eclipticLongitudeDegrees = meanLongitudeDegrees + 1.915 * Math.sin(meanAnomaly) + 0.02 * Math.sin(2 * meanAnomaly)
  target.eclipticLongitudeRadians = wrapDegrees(eclipticLongitudeDegrees) * RADIANS_PER_DEGREE
  target.obliquityRadians = (23.439 - 4e-7 * days) * RADIANS_PER_DEGREE
  target.distanceAstronomicalUnits = 1.00014 - 0.01671 * Math.cos(meanAnomaly) - 0.00014 * Math.cos(2 * meanAnomaly)
  return target
}

const eclipticScratch: SunEclipticCoordinates = { eclipticLongitudeRadians: 0, obliquityRadians: 0, distanceAstronomicalUnits: 0 }

/**
 * Unit vector towards the sun in the Earth-centred inertial frame of date (equator and equinox of date:
 * +X to the vernal equinox, +Z to the north celestial pole).
 *
 * @example
 * ```ts
 * import { getSunDirectionECI } from '@earthkit/globe/atmosphere'
 *
 * const towardsSun = getSunDirectionECI(new Date('2026-06-21T12:00:00Z'))
 * ```
 */
export const getSunDirectionECI = (date: Date, target = new Vector3()): Vector3 => {
  const { eclipticLongitudeRadians: longitude, obliquityRadians: obliquity } = getSunEclipticCoordinates(date, eclipticScratch)
  return target.set(Math.cos(longitude), Math.cos(obliquity) * Math.sin(longitude), Math.sin(obliquity) * Math.sin(longitude))
}

/**
 * Greenwich mean sidereal time: the angle from the vernal equinox to the Greenwich meridian, in radians.
 *
 * @example
 * ```ts
 * import { getGreenwichMeanSiderealTime } from '@earthkit/globe/atmosphere'
 *
 * const angleRadians = getGreenwichMeanSiderealTime(new Date())
 * ```
 */
export const getGreenwichMeanSiderealTime = (date: Date): number => {
  const days = getDaysSinceJ2000(date)
  const centuries = days / DAYS_PER_JULIAN_CENTURY
  const degrees = 280.46061837 + 360.98564736629 * days + 0.000387933 * centuries ** 2 - centuries ** 3 / 38_710_000
  return wrapDegrees(degrees) * RADIANS_PER_DEGREE
}

/**
 * Rotates a vector from the inertial frame of date to Earth-centred, Earth-fixed (ECEF) axes, in place.
 *
 * @example
 * ```ts
 * import { getSunDirectionECI, rotateECIToECEF } from '@earthkit/globe/atmosphere'
 *
 * import { Vector3 } from 'three'
 *
 * const date = new Date()
 * const sunDirection = rotateECIToECEF(getSunDirectionECI(date, new Vector3()), date)
 * ```
 */
export const rotateECIToECEF = (vector: Vector3, date: Date): Vector3 => {
  const angle = getGreenwichMeanSiderealTime(date)
  const cosine = Math.cos(angle)
  const sine = Math.sin(angle)
  return vector.set(cosine * vector.x + sine * vector.y, -sine * vector.x + cosine * vector.y, vector.z)
}

/**
 * Unit vector towards the sun in Earth-centred, Earth-fixed (ECEF) axes, for a date.
 *
 * @example
 * ```ts
 * import { getSunDirectionECEF } from '@earthkit/globe/atmosphere'
 *
 * import { Vector3 } from 'three'
 *
 * const sunDirection = getSunDirectionECEF(new Date(), new Vector3()) // unit, in the scene's ECEF axes
 * ```
 */
export const getSunDirectionECEF = (date: Date, target = new Vector3()): Vector3 => {
  return rotateECIToECEF(getSunDirectionECI(date, target), date)
}

/**
 * Geographic point where the sun is at the zenith, as `[longitudeDegrees, latitudeDegrees]` (geocentric latitude, which is the declination).
 * @example
 * ```ts
 * import { getSubsolarPoint } from '@earthkit/globe/atmosphere'
 *
 * const [longitudeDegrees, latitudeDegrees] = getSubsolarPoint(new Date())
 * ```
 */
export const getSubsolarPoint = (date: Date): [longitudeDegrees: number, latitudeDegrees: number] => {
  const direction = getSunDirectionECEF(date)
  return [Math.atan2(direction.y, direction.x) / RADIANS_PER_DEGREE, Math.asin(direction.z) / RADIANS_PER_DEGREE]
}

/** Mean equatorial radius of the Earth used by the Almanac's lunar parallax, in kilometres. */
const EARTH_RADIUS_FOR_PARALLAX_KILOMETERS = 6378.14
/** Mean radius of the Moon, in kilometres. */
export const MOON_RADIUS_KILOMETERS = 1737.4

const sinDegrees = (degrees: number): number => {
  return Math.sin(degrees * RADIANS_PER_DEGREE)
}

const cosDegrees = (degrees: number): number => {
  return Math.cos(degrees * RADIANS_PER_DEGREE)
}

/** The Moon's geocentric ecliptic longitude and latitude, and its distance from the Earth's centre. */
export interface MoonEclipticCoordinates {
  eclipticLongitudeRadians: number
  eclipticLatitudeRadians: number
  distanceKilometers: number
}

/**
 * The Moon's geocentric ecliptic coordinates for a date. Writes into `target` (allocation-free when one is passed).
 *
 * @example
 * ```ts
 * import { getMoonEclipticCoordinates } from '@earthkit/globe/atmosphere'
 *
 * const { eclipticLongitudeRadians, distanceKilometers } = getMoonEclipticCoordinates(new Date())
 * ```
 */
export const getMoonEclipticCoordinates = (
  date: Date,
  target: MoonEclipticCoordinates = { eclipticLongitudeRadians: 0, eclipticLatitudeRadians: 0, distanceKilometers: 0 },
): MoonEclipticCoordinates => {
  const centuries = getDaysSinceJ2000(date) / DAYS_PER_JULIAN_CENTURY
  const longitudeDegrees =
    218.32 +
    481_267.881 * centuries +
    6.29 * sinDegrees(135.0 + 477_198.87 * centuries) -
    1.27 * sinDegrees(259.3 - 413_335.36 * centuries) +
    0.66 * sinDegrees(235.7 + 890_534.22 * centuries) +
    0.21 * sinDegrees(269.9 + 954_397.74 * centuries) -
    0.19 * sinDegrees(357.5 + 35_999.05 * centuries) -
    0.11 * sinDegrees(186.5 + 966_404.03 * centuries)
  const latitudeDegrees =
    5.13 * sinDegrees(93.3 + 483_202.02 * centuries) +
    0.28 * sinDegrees(228.2 + 960_400.89 * centuries) -
    0.28 * sinDegrees(318.3 + 6003.15 * centuries) -
    0.17 * sinDegrees(217.6 - 407_332.21 * centuries)
  const parallaxDegrees =
    0.9508 +
    0.0518 * cosDegrees(135.0 + 477_198.87 * centuries) +
    0.0095 * cosDegrees(259.3 - 413_335.36 * centuries) +
    0.0078 * cosDegrees(235.7 + 890_534.22 * centuries) +
    0.0028 * cosDegrees(269.9 + 954_397.74 * centuries)
  target.eclipticLongitudeRadians = wrapDegrees(longitudeDegrees) * RADIANS_PER_DEGREE
  target.eclipticLatitudeRadians = latitudeDegrees * RADIANS_PER_DEGREE
  target.distanceKilometers = EARTH_RADIUS_FOR_PARALLAX_KILOMETERS / sinDegrees(parallaxDegrees)
  return target
}

const moonScratch: MoonEclipticCoordinates = { eclipticLongitudeRadians: 0, eclipticLatitudeRadians: 0, distanceKilometers: 0 }

/**
 * The Moon's position relative to the Earth's centre in the inertial frame of date (as `getSunDirectionECI`), in
 * kilometres. Seen from the ground it shifts by up to 1° from this direction (parallax): subtract the observer's
 * position for the direction they see.
 *
 * @example
 * ```ts
 * import { getMoonPositionECI } from '@earthkit/globe/atmosphere'
 *
 * const moonKilometers = getMoonPositionECI(new Date())
 * ```
 */
export const getMoonPositionECI = (date: Date, target = new Vector3()): Vector3 => {
  const { eclipticLongitudeRadians: longitude, eclipticLatitudeRadians: latitude, distanceKilometers } = getMoonEclipticCoordinates(date, moonScratch)
  const obliquity = (23.439 - 4e-7 * getDaysSinceJ2000(date)) * RADIANS_PER_DEGREE
  // The direction in ecliptic axes, then turned about the equinox by the obliquity into equatorial axes.
  const eclipticX = Math.cos(latitude) * Math.cos(longitude)
  const eclipticY = Math.cos(latitude) * Math.sin(longitude)
  const eclipticZ = Math.sin(latitude)
  return target
    .set(
      eclipticX,
      Math.cos(obliquity) * eclipticY - Math.sin(obliquity) * eclipticZ,
      Math.sin(obliquity) * eclipticY + Math.cos(obliquity) * eclipticZ,
    )
    .multiplyScalar(distanceKilometers)
}

/**
 * The Moon's position relative to the Earth's centre in Earth-centred, Earth-fixed (ECEF) axes, in kilometres.
 *
 * @example
 * ```ts
 * import { getMoonPositionECEF } from '@earthkit/globe/atmosphere'
 *
 * import { Vector3 } from 'three'
 *
 * declare const observerKilometers: Vector3
 *
 * // The direction the observer sees it in: parallax shifts it by up to 1° from the Earth-centred one.
 * const towardsMoon = getMoonPositionECEF(new Date()).sub(observerKilometers).normalize()
 * ```
 */
export const getMoonPositionECEF = (date: Date, target = new Vector3()): Vector3 => {
  return rotateECIToECEF(getMoonPositionECI(date, target), date)
}

const sunScratch = /*#__PURE__*/ new Vector3()
const moonDirectionScratch = /*#__PURE__*/ new Vector3()

/**
 * Fraction of the Moon's disk lit by the sun, seen from the Earth's centre: 0 at new moon, 1 at full moon. From the
 * sun's and the Moon's directions (the sun taken as infinitely far).
 *
 * @example
 * ```ts
 * import { getMoonIlluminatedFraction } from '@earthkit/globe/atmosphere'
 *
 * const litShare = getMoonIlluminatedFraction(new Date()) // 0 at new moon, 1 at full moon
 * ```
 */
export const getMoonIlluminatedFraction = (date: Date): number => {
  getSunDirectionECI(date, sunScratch)
  getMoonPositionECI(date, moonDirectionScratch).normalize()
  // The phase angle (sun, Moon, Earth) is the supplement of the Moon-Earth-sun elongation.
  return (1 - sunScratch.dot(moonDirectionScratch)) / 2
}
