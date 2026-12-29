import { Vector3, type Matrix3 } from 'three'

import { NUTATION_2000B_COLUMNS, NUTATION_2000B_TERMS } from './nutationTerms.js'

// Apparent places of date: IAU 2006 precession, IAU 2000B nutation, the Earth rotation angle and annual aberration, after
// the IERS Conventions (2010) and SOFA. Accuracy and what is left out: docs/spike/SPIKE.md, "Star positions".

const MILLISECONDS_PER_DAY = 86_400_000
/** Julian date of the Unix epoch, 1970-01-01T00:00Z. */
const JULIAN_DATE_UNIX_EPOCH = 2_440_587.5
/** Julian date of J2000.0, 2000-01-01T12:00 TT. */
const JULIAN_DATE_J2000 = 2_451_545
const DAYS_PER_JULIAN_CENTURY = 36_525
/** Days in a Julian year. */
const DAYS_PER_JULIAN_YEAR = 365.25

/**
 * Terrestrial Time minus UTC, seconds: 37 leap seconds (since 2017) plus TT − TAI. Precession and nutation hardly move in
 * a minute, so the leap seconds of other years change nothing that shows.
 */
export const TERRESTRIAL_TIME_MINUS_UTC_SECONDS = 69.184
const ARCSECONDS_TO_RADIANS = Math.PI / (180 * 3600)
const TURN_ARCSECONDS = 1_296_000
/** The nutation series' unit, 0.1 microarcsecond, in radians. */
const NUTATION_UNIT_RADIANS = ARCSECONDS_TO_RADIANS / 1e7
/** IAU 2000B's fixed offsets in place of the planetary terms, radians. */
const NUTATION_PLANETARY_LONGITUDE_RADIANS = -0.135e-3 * ARCSECONDS_TO_RADIANS
const NUTATION_PLANETARY_OBLIQUITY_RADIANS = 0.388e-3 * ARCSECONDS_TO_RADIANS
/** The speed of light, kilometres per second. */
const SPEED_OF_LIGHT_KILOMETERS_PER_SECOND = 299_792.458
const ASTRONOMICAL_UNIT_KILOMETERS = 149_597_870.7
const SECONDS_PER_DAY = 86_400
const RADIANS_PER_DEGREE = Math.PI / 180

/**
 * Julian date in Terrestrial Time of a UTC date, as days since J2000.0.
 *
 * @example
 * ```ts
 * import { getTerrestrialDaysSinceJ2000 } from '@earthkit/stars'
 *
 * const days = getTerrestrialDaysSinceJ2000(new Date('2000-01-01T11:58:55.816Z')) // 0: J2000.0
 * ```
 */
export const getTerrestrialDaysSinceJ2000 = (date: Date): number => {
  return (date.getTime() + TERRESTRIAL_TIME_MINUS_UTC_SECONDS * 1000) / MILLISECONDS_PER_DAY + JULIAN_DATE_UNIX_EPOCH - JULIAN_DATE_J2000
}

/**
 * The date as a Julian epoch in Terrestrial Time (2000.0 at J2000.0): the epoch star catalogues and proper motions use.
 *
 * @example
 * ```ts
 * import { getJulianEpoch } from '@earthkit/stars'
 *
 * const epoch = getJulianEpoch(new Date('2026-07-02T12:00:00Z')) // about 2026.5
 * ```
 */
export const getJulianEpoch = (date: Date): number => {
  return 2000 + getTerrestrialDaysSinceJ2000(date) / DAYS_PER_JULIAN_YEAR
}

/**
 * The Earth rotation angle (IAU 2000): how far the Earth has turned about its pole from the celestial intermediate origin,
 * radians in [0, 2π). It follows UT1, which drifts from UTC by up to 0.9 s (13.5 arcseconds of turn): give the IERS's
 * published UT1 − UTC for a sky to the arcsecond.
 *
 * @param date The UTC date.
 * @param ut1MinusUtcSeconds UT1 − UTC from IERS Bulletin A. Default: 0.
 *
 * @example
 * ```ts
 * import { getEarthRotationAngle } from '@earthkit/stars'
 *
 * const angleRadians = getEarthRotationAngle(new Date(), 0.05)
 * ```
 */
export const getEarthRotationAngle = (date: Date, ut1MinusUtcSeconds = 0): number => {
  // Whole days and the fraction apart, so that the turn keeps its precision.
  const milliseconds = date.getTime() + ut1MinusUtcSeconds * 1000
  const days = milliseconds / MILLISECONDS_PER_DAY + (JULIAN_DATE_UNIX_EPOCH - JULIAN_DATE_J2000)
  const fraction = days - Math.floor(days)
  const turns = fraction + 0.779_057_273_264 + 0.002_737_811_911_354_48 * days

  return (turns - Math.floor(turns)) * 2 * Math.PI
}

/** The nutation in longitude and in obliquity, radians. */
export interface Nutation {
  longitudeRadians: number
  obliquityRadians: number
}

/**
 * The nutation of the Earth's pole (IAU 2000B) for a date: about 17 arcseconds in longitude and 9 in obliquity, through an
 * 18.6-year cycle. Writes into `target` (allocation-free when one is passed).
 *
 * @param centuries Julian centuries of Terrestrial Time since J2000.0.
 *
 * @example
 * ```ts
 * import { getNutation, getTerrestrialDaysSinceJ2000 } from '@earthkit/stars'
 *
 * const nutation = getNutation(getTerrestrialDaysSinceJ2000(new Date()) / 36_525)
 * ```
 */
export const getNutation = (centuries: number, target?: Nutation): Nutation => {
  // The Delaunay arguments (Simon et al. 1994).
  const moonAnomaly = ((485_868.249036 + 1_717_915_923.2178 * centuries) % TURN_ARCSECONDS) * ARCSECONDS_TO_RADIANS
  const sunAnomaly = ((1_287_104.79305 + 129_596_581.0481 * centuries) % TURN_ARCSECONDS) * ARCSECONDS_TO_RADIANS
  const moonLatitudeArgument = ((335_779.526232 + 1_739_527_262.8478 * centuries) % TURN_ARCSECONDS) * ARCSECONDS_TO_RADIANS
  const moonElongation = ((1_072_260.70369 + 1_602_961_601.209 * centuries) % TURN_ARCSECONDS) * ARCSECONDS_TO_RADIANS
  const moonNode = ((450_160.398036 - 6_962_890.5431 * centuries) % TURN_ARCSECONDS) * ARCSECONDS_TO_RADIANS
  const terms = NUTATION_2000B_TERMS
  let longitude = 0
  let obliquity = 0

  // Smallest terms first, as SOFA sums them.
  for (let row = terms.length - NUTATION_2000B_COLUMNS; row >= 0; row -= NUTATION_2000B_COLUMNS) {
    const argument =
      terms[row]! * moonAnomaly +
      terms[row + 1]! * sunAnomaly +
      terms[row + 2]! * moonLatitudeArgument +
      terms[row + 3]! * moonElongation +
      terms[row + 4]! * moonNode
    const sine = Math.sin(argument)
    const cosine = Math.cos(argument)

    longitude += (terms[row + 5]! + terms[row + 6]! * centuries) * sine + terms[row + 7]! * cosine
    obliquity += (terms[row + 8]! + terms[row + 9]! * centuries) * cosine + terms[row + 10]! * sine
  }

  const output = target ?? { longitudeRadians: 0, obliquityRadians: 0 }

  output.longitudeRadians = longitude * NUTATION_UNIT_RADIANS + NUTATION_PLANETARY_LONGITUDE_RADIANS
  output.obliquityRadians = obliquity * NUTATION_UNIT_RADIANS + NUTATION_PLANETARY_OBLIQUITY_RADIANS

  return output
}

/**
 * The mean obliquity of the ecliptic (IAU 2006), radians.
 *
 * @param centuries Julian centuries of Terrestrial Time since J2000.0.
 *
 * @example
 * ```ts
 * import { getMeanObliquity } from '@earthkit/stars'
 *
 * const obliquityRadians = getMeanObliquity(0) // 23.439 279°
 * ```
 */
export const getMeanObliquity = (centuries: number): number => {
  return (
    (84_381.406 + (-46.836769 + (-0.0001831 + (0.0020034 + (-0.000000576 - 0.0000000434 * centuries) * centuries) * centuries) * centuries) * centuries) *
    ARCSECONDS_TO_RADIANS
  )
}

/** A 3 × 3 matrix, row-major, for the work in double precision. */
type RowMatrix = Float64Array

/** `matrix` = R_x(angle) × `matrix`: SOFA's rotation of the frame about x. */
const rotateX = (angle: number, matrix: RowMatrix): void => {
  const sine = Math.sin(angle)
  const cosine = Math.cos(angle)

  for (let column = 0; column < 3; column++) {
    const y = matrix[3 + column]!
    const z = matrix[6 + column]!

    matrix[3 + column] = cosine * y + sine * z
    matrix[6 + column] = -sine * y + cosine * z
  }
}

/** `matrix` = R_y(angle) × `matrix`. */
const rotateY = (angle: number, matrix: RowMatrix): void => {
  const sine = Math.sin(angle)
  const cosine = Math.cos(angle)

  for (let column = 0; column < 3; column++) {
    const x = matrix[column]!
    const z = matrix[6 + column]!

    matrix[column] = cosine * x - sine * z
    matrix[6 + column] = sine * x + cosine * z
  }
}

/** `matrix` = R_z(angle) × `matrix`. */
const rotateZ = (angle: number, matrix: RowMatrix): void => {
  const sine = Math.sin(angle)
  const cosine = Math.cos(angle)

  for (let column = 0; column < 3; column++) {
    const x = matrix[column]!
    const y = matrix[3 + column]!

    matrix[column] = cosine * x + sine * y
    matrix[3 + column] = -sine * x + cosine * y
  }
}

const setIdentity = (matrix: RowMatrix): void => {
  matrix.fill(0)
  matrix[0] = 1
  matrix[4] = 1
  matrix[8] = 1
}

const toMatrix3 = (matrix: RowMatrix, target: Matrix3): Matrix3 => {
  return target.set(matrix[0]!, matrix[1]!, matrix[2]!, matrix[3]!, matrix[4]!, matrix[5]!, matrix[6]!, matrix[7]!, matrix[8]!)
}

const precessionScratch: RowMatrix = /*#__PURE__*/ new Float64Array(9)
const intermediateScratch: RowMatrix = /*#__PURE__*/ new Float64Array(9)
const nutationScratch: Nutation = { longitudeRadians: 0, obliquityRadians: 0 }

/** The Fukushima-Williams angles of the IAU 2006 precession, frame bias included (SOFA's pfw06), radians. */
interface PrecessionAngles {
  gamma: number
  phi: number
  psi: number
}

const anglesScratch: PrecessionAngles = { gamma: 0, phi: 0, psi: 0 }

/** @hot */
const fillPrecessionAngles = (centuries: number, target: PrecessionAngles): PrecessionAngles => {
  target.gamma =
    (-0.052928 + (10.556378 + (0.4932044 + (-0.00031238 + (-0.000002788 + 0.000000026 * centuries) * centuries) * centuries) * centuries) * centuries) *
    ARCSECONDS_TO_RADIANS
  target.phi =
    (84_381.412819 + (-46.811016 + (0.0511268 + (0.00053289 + (-0.00000044 - 0.0000000176 * centuries) * centuries) * centuries) * centuries) * centuries) *
    ARCSECONDS_TO_RADIANS
  target.psi =
    (-0.041775 + (5038.481484 + (1.5584175 + (-0.00018522 + (-0.000026452 - 0.0000000148 * centuries) * centuries) * centuries) * centuries) * centuries) *
    ARCSECONDS_TO_RADIANS

  return target
}

/** Fills `matrix` with the bias, precession and nutation (GCRS to the true equator and equinox of date). */
const fillPrecessionNutation = (centuries: number, matrix: RowMatrix): RowMatrix => {
  const { gamma, phi, psi } = fillPrecessionAngles(centuries, anglesScratch)
  const nutation = getNutation(centuries, nutationScratch)

  setIdentity(matrix)
  rotateZ(gamma, matrix)
  rotateX(phi, matrix)
  rotateZ(-(psi + nutation.longitudeRadians), matrix)
  rotateX(-(getMeanObliquity(centuries) + nutation.obliquityRadians), matrix)

  return matrix
}

const eclipticScratch: RowMatrix = /*#__PURE__*/ new Float64Array(9)

/**
 * The rotation from the mean ecliptic and equinox of date (the frame of lunar and planetary theories such as Meeus') to
 * the celestial reference frame (GCRS): IAU 2006 precession and frame bias, without nutation. Writes into `target`.
 *
 * @example
 * ```ts
 * import { getMeanEclipticToCelestialMatrix } from '@earthkit/stars'
 * import { Matrix3, Vector3 } from 'three'
 *
 * // A body at ecliptic longitude 90°, latitude 0, of date, in the GCRS.
 * const direction = new Vector3(0, 1, 0).applyMatrix3(getMeanEclipticToCelestialMatrix(new Date(), new Matrix3()))
 * ```
 *
 * @hot
 */
export const getMeanEclipticToCelestialMatrix = (date: Date, target: Matrix3): Matrix3 => {
  const { gamma, phi, psi } = fillPrecessionAngles(getTerrestrialDaysSinceJ2000(date) / DAYS_PER_JULIAN_CENTURY, anglesScratch)

  // SOFA's moon98: Rz(−γ) Rx(−φ) Rz(ψ), from the ecliptic of date back to the GCRS.
  setIdentity(eclipticScratch)
  rotateZ(psi, eclipticScratch)
  rotateX(-phi, eclipticScratch)
  rotateZ(-gamma, eclipticScratch)

  return toMatrix3(eclipticScratch, target)
}

/**
 * The rotation from the celestial reference frame (GCRS, the axes of star catalogues) to the true equator and equinox of
 * date: frame bias, precession (IAU 2006) and nutation (IAU 2000B). Writes into `target`.
 *
 * @example
 * ```ts
 * import { getPrecessionNutationMatrix } from '@earthkit/stars'
 * import { Matrix3 } from 'three'
 *
 * const ofDate = getPrecessionNutationMatrix(new Date(), new Matrix3())
 * ```
 */
export const getPrecessionNutationMatrix = (date: Date, target: Matrix3): Matrix3 => {
  return toMatrix3(fillPrecessionNutation(getTerrestrialDaysSinceJ2000(date) / DAYS_PER_JULIAN_CENTURY, precessionScratch), target)
}

/** Options of `getCelestialToTerrestrialMatrix`. */
export interface CelestialToTerrestrialOptions {
  /** UT1 − UTC from IERS Bulletin A, seconds (see `getEarthRotationAngle`). Default: 0. */
  ut1MinusUtcSeconds?: number
}

/**
 * Fills `matrix` with the celestial-to-intermediate rotation (SOFA's c2ixys, with s = −XY/2: the CIO locator's other
 * terms grow by about 4 milliarcseconds a century).
 */
const fillCelestialToIntermediate = (precessionNutation: RowMatrix, matrix: RowMatrix): RowMatrix => {
  // The celestial intermediate pole in the GCRS: the bottom row of the precession-nutation matrix.
  const x = precessionNutation[6]!
  const y = precessionNutation[7]!
  const locator = (-x * y) / 2
  const squared = x * x + y * y
  const azimuth = squared > 0 ? Math.atan2(y, x) : 0
  const tilt = Math.atan(Math.sqrt(squared / (1 - squared)))

  setIdentity(matrix)
  rotateZ(azimuth, matrix)
  rotateY(tilt, matrix)
  rotateZ(-(azimuth + locator), matrix)

  return matrix
}

/**
 * The rotation from the celestial reference frame (GCRS: star catalogues' axes) to Earth-centred, Earth-fixed axes for a
 * date (the IAU 2006/2000 CIO-based chain without polar motion, under half an arcsecond). Apply it to a star's apparent
 * direction to find it in the earth's frame. Writes into `target`.
 *
 * @example
 * ```ts
 * import { getCelestialToTerrestrialMatrix } from '@earthkit/stars'
 * import { Matrix3, Vector3 } from 'three'
 *
 * const toEarth = getCelestialToTerrestrialMatrix(new Date(), new Matrix3(), { ut1MinusUtcSeconds: 0.05 })
 * const polaris = new Vector3(0.0105, 0.0101, 0.9999).normalize().applyMatrix3(toEarth)
 * ```
 *
 * @hot
 */
export const getCelestialToTerrestrialMatrix = (date: Date, target: Matrix3, options?: CelestialToTerrestrialOptions): Matrix3 => {
  const centuries = getTerrestrialDaysSinceJ2000(date) / DAYS_PER_JULIAN_CENTURY
  const intermediate = fillCelestialToIntermediate(fillPrecessionNutation(centuries, precessionScratch), intermediateScratch)

  rotateZ(getEarthRotationAngle(date, options?.ut1MinusUtcSeconds ?? 0), intermediate)

  return toMatrix3(intermediate, target)
}

/** The sun's geometric longitude (mean equinox of date) and distance, Meeus ch. 25: written into the scratch pair. */
const sunScratch = { longitudeRadians: 0, distanceAstronomicalUnits: 0 }

const fillSunPosition = (terrestrialDays: number): void => {
  const centuries = terrestrialDays / DAYS_PER_JULIAN_CENTURY
  const meanLongitude = 280.46646 + (36_000.76983 + 0.0003032 * centuries) * centuries
  const meanAnomaly = (357.52911 + (35_999.05029 - 0.0001537 * centuries) * centuries) * RADIANS_PER_DEGREE
  const eccentricity = 0.016708634 - (0.000042037 + 0.0000001267 * centuries) * centuries
  const centre =
    (1.914602 - (0.004817 + 0.000014 * centuries) * centuries) * Math.sin(meanAnomaly) +
    (0.019993 - 0.000101 * centuries) * Math.sin(2 * meanAnomaly) +
    0.000289 * Math.sin(3 * meanAnomaly)
  const trueAnomaly = meanAnomaly + centre * RADIANS_PER_DEGREE

  sunScratch.longitudeRadians = (meanLongitude + centre) * RADIANS_PER_DEGREE
  sunScratch.distanceAstronomicalUnits = (1.000001018 * (1 - eccentricity * eccentricity)) / (1 + eccentricity * Math.cos(trueAnomaly))
}

const earthPositionBefore = /*#__PURE__*/ new Vector3()
const earthPositionAfter = /*#__PURE__*/ new Vector3()
const velocityPrecessionScratch: RowMatrix = /*#__PURE__*/ new Float64Array(9)

/** The Earth's heliocentric position in the ecliptic of date, astronomical units. */
const getEarthEclipticPosition = (terrestrialDays: number, target: Vector3): Vector3 => {
  fillSunPosition(terrestrialDays)
  const distance = sunScratch.distanceAstronomicalUnits
  const longitude = sunScratch.longitudeRadians

  return target.set(-distance * Math.cos(longitude), -distance * Math.sin(longitude), 0)
}

/**
 * The Earth's velocity about the sun in the celestial reference frame (GCRS axes), as a fraction of the speed of light
 * (about 1e-4): what annual aberration needs (`applyAberration`). From the sun's orbit to about 0.1%, so the aberration
 * it gives (up to 20.5 arcseconds) is right to about 0.03 arcseconds. Writes into `target`.
 *
 * @example
 * ```ts
 * import { getEarthVelocity } from '@earthkit/stars'
 * import { Vector3 } from 'three'
 *
 * const velocity = getEarthVelocity(new Date(), new Vector3())
 * ```
 *
 * @hot
 */
export const getEarthVelocity = (date: Date, target: Vector3): Vector3 => {
  const days = getTerrestrialDaysSinceJ2000(date)
  const halfStepDays = 0.25

  getEarthEclipticPosition(days - halfStepDays, earthPositionBefore)
  getEarthEclipticPosition(days + halfStepDays, earthPositionAfter)
  // Astronomical units per day, ecliptic of date, then equator of date: about the x axis by the obliquity.
  const scale = ASTRONOMICAL_UNIT_KILOMETERS / (2 * halfStepDays * SECONDS_PER_DAY * SPEED_OF_LIGHT_KILOMETERS_PER_SECOND)
  const eclipticX = (earthPositionAfter.x - earthPositionBefore.x) * scale
  const eclipticY = (earthPositionAfter.y - earthPositionBefore.y) * scale
  const obliquity = getMeanObliquity(days / DAYS_PER_JULIAN_CENTURY)
  const x = eclipticX
  const y = eclipticY * Math.cos(obliquity)
  const z = eclipticY * Math.sin(obliquity)
  // Back from the equator of date to the GCRS: the transpose of the precession-nutation matrix.
  const matrix = fillPrecessionNutation(days / DAYS_PER_JULIAN_CENTURY, velocityPrecessionScratch)

  return target.set(
    matrix[0]! * x + matrix[3]! * y + matrix[6]! * z,
    matrix[1]! * x + matrix[4]! * y + matrix[7]! * z,
    matrix[2]! * x + matrix[5]! * y + matrix[8]! * z,
  )
}

/**
 * Moves a direction by annual aberration (first order, to a few milliarcseconds): where a star in direction `direction`
 * appears to an observer moving at `velocity` (fractions of the speed of light, from `getEarthVelocity`). In place.
 *
 * @example
 * ```ts
 * import { applyAberration, getEarthVelocity } from '@earthkit/stars'
 * import { Vector3 } from 'three'
 *
 * const velocity = getEarthVelocity(new Date(), new Vector3())
 * const seen = applyAberration(new Vector3(1, 0, 0), velocity)
 * ```
 *
 * @hot
 */
export const applyAberration = (direction: Vector3, velocity: Vector3): Vector3 => {
  const along = direction.dot(velocity)

  return direction
    .set(direction.x + velocity.x - along * direction.x, direction.y + velocity.y - along * direction.y, direction.z + velocity.z - along * direction.z)
    .normalize()
}
