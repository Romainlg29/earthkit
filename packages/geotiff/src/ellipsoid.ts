// The ellipsoids of the grids, and the auxiliary latitudes the projections are written with. GRS 80, of ETRS89 and NAD83, is taken
// for WGS 84, 0.1 mm off.
/**
 * The equator's radius.
 *
 * @internal
 */
export const SEMI_MAJOR_AXIS_METERS = 6378137
/**
 * Degrees in a radian.
 *
 * @internal
 */
export const DEGREES = 180 / Math.PI

/** The shape a datum gives the Earth. */
export interface Ellipsoid {
  semiMajorAxisMeters: number
  /** How much shorter the polar axis is, as a share. */
  flattening: number
  eccentricitySquared: number
  eccentricity: number
}

const ellipsoid = (semiMajorAxisMeters: number, inverseFlattening: number): Ellipsoid => {
  const flattening = 1 / inverseFlattening
  const eccentricitySquared = flattening * (2 - flattening)

  return { semiMajorAxisMeters, flattening, eccentricitySquared, eccentricity: Math.sqrt(eccentricitySquared) }
}

/**
 * The ellipsoid of GPS, and near enough that of every modern datum.
 *
 * @internal
 */
export const WGS_84 = ellipsoid(SEMI_MAJOR_AXIS_METERS, 298.257223563)
/**
 * Great Britain's.
 *
 * @internal
 */
export const AIRY_1830 = ellipsoid(6377563.396, 299.3249646)
/**
 * The Netherlands' and Switzerland's.
 *
 * @internal
 */
export const BESSEL_1841 = ellipsoid(6377397.155, 299.1528128)

const { eccentricitySquared: ECCENTRICITY_SQUARED, eccentricity: ECCENTRICITY } = WGS_84
const LATITUDE_ITERATIONS = 6
/** Past this isometric latitude a position is within a micrometre of the pole, and its tangent would overflow further on. */
const POLAR_ISOMETRIC_LATITUDE = 32
const E2 = ECCENTRICITY_SQUARED
const E4 = E2 * E2
const E6 = E4 * E2
const AUTHALIC_INVERSE_SERIES = [E2 / 3 + (31 / 180) * E4 + (517 / 5040) * E6, (23 / 360) * E4 + (251 / 3780) * E6, (761 / 45360) * E6]

/**
 * Tangent of the conformal latitude, from the tangent of the geodetic one.
 *
 * @internal
 */
export const conformalTangent = (tangent: number, { eccentricity }: Ellipsoid = WGS_84): number => {
  const sigma = Math.sinh(eccentricity * Math.atanh((eccentricity * tangent) / Math.hypot(1, tangent)))

  return tangent * Math.hypot(1, sigma) - sigma * Math.hypot(1, tangent)
}

/**
 * Tangent of the geodetic latitude, from the tangent of the conformal one.
 *
 * @internal
 */
export const geodeticTangent = (conformal: number, shape: Ellipsoid = WGS_84): number => {
  const polarShare = 1 - shape.eccentricitySquared
  let tangent = conformal

  // Newton's method (Karney 2011), which settles in two or three steps.
  for (let iteration = 0; iteration < LATITUDE_ITERATIONS; iteration++) {
    const estimate = conformalTangent(tangent, shape)

    tangent += (((conformal - estimate) / Math.hypot(1, estimate)) * (1 + polarShare * tangent * tangent)) / (polarShare * Math.hypot(1, tangent))
  }

  return tangent
}

/**
 * Height of a latitude on a Mercator map of radius 1: infinite at the poles.
 *
 * @internal
 */
export const isometricLatitude = (latitudeDegrees: number, shape: Ellipsoid = WGS_84): number => {
  if (Math.abs(latitudeDegrees) >= 90) return latitudeDegrees > 0 ? Infinity : -Infinity

  return Math.asinh(conformalTangent(Math.tan(latitudeDegrees / DEGREES), shape))
}

/**
 * The geodetic latitude in degrees of an isometric one.
 *
 * @internal
 */
export const latitudeOfIsometric = (isometric: number, shape: Ellipsoid = WGS_84): number => {
  if (Math.abs(isometric) > POLAR_ISOMETRIC_LATITUDE) return isometric > 0 ? 90 : -90

  return Math.atan(geodeticTangent(Math.sinh(isometric), shape)) * DEGREES
}

/**
 * Radius of a parallel, as a share of the semi-major axis.
 *
 * @internal
 */
export const parallelRadius = (latitudeDegrees: number): number => {
  const sine = Math.sin(latitudeDegrees / DEGREES)

  return Math.cos(latitudeDegrees / DEGREES) / Math.sqrt(1 - ECCENTRICITY_SQUARED * sine * sine)
}

/**
 * Grows with the area between the equator and a latitude: Snyder's q.
 *
 * @internal
 */
export const authalicArea = (latitudeDegrees: number): number => {
  const sine = Math.sin(latitudeDegrees / DEGREES)

  return (1 - ECCENTRICITY_SQUARED) * (sine / (1 - ECCENTRICITY_SQUARED * sine * sine) + Math.atanh(ECCENTRICITY * sine) / ECCENTRICITY)
}

/**
 * `authalicArea` of the north pole.
 *
 * @internal
 */
export const POLAR_AUTHALIC_AREA = authalicArea(90)

/**
 * The geodetic latitude of an authalic one in radians, to a millimetre; NaN in gives NaN out.
 *
 * @internal
 */
export const latitudeOfAuthalic = (authalic: number): number => {
  let latitude = authalic

  for (const [index, coefficient] of AUTHALIC_INVERSE_SERIES.entries()) latitude += coefficient * Math.sin(2 * (index + 1) * authalic)

  return latitude * DEGREES
}

/**
 * Degrees east of a meridian, from -180 to 180.
 *
 * @internal
 */
export const degreesEastOf = (longitude: number, meridianDegrees: number): number => ((((longitude - meridianDegrees + 180) % 360) + 360) % 360) - 180
