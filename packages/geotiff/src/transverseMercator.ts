// The transverse Mercator projection (UTM and national grids) by Krüger's series to the fourth order: under a millimetre within a zone.
const SEMI_MAJOR_AXIS_METERS = 6378137
const FLATTENING = 1 / 298.257223563
const THIRD_FLATTENING = FLATTENING / (2 - FLATTENING)
const N1 = THIRD_FLATTENING
const N2 = N1 * N1
const N3 = N2 * N1
const N4 = N3 * N1
const RECTIFYING_RADIUS_METERS = (SEMI_MAJOR_AXIS_METERS / (1 + N1)) * (1 + N2 / 4 + N4 / 64)
const ECCENTRICITY = Math.sqrt(FLATTENING * (2 - FLATTENING))
const FORWARD_SERIES = [
  N1 / 2 - (2 / 3) * N2 + (5 / 16) * N3 + (41 / 180) * N4,
  (13 / 48) * N2 - (3 / 5) * N3 + (557 / 1440) * N4,
  (61 / 240) * N3 - (103 / 140) * N4,
  (49561 / 161280) * N4,
]
const INVERSE_SERIES = [
  N1 / 2 - (2 / 3) * N2 + (37 / 96) * N3 - (1 / 360) * N4,
  (1 / 48) * N2 + (1 / 15) * N3 - (437 / 1440) * N4,
  (17 / 480) * N3 - (37 / 840) * N4,
  (4397 / 161280) * N4,
]
/** Past this many degrees from the central meridian the series drifts, and the plane folds. */
const MAXIMUM_LONGITUDE_OFFSET_DEGREES = 45
const DEGREES = 180 / Math.PI
const LATITUDE_ITERATIONS = 6

/** The meridian the plane is centred on, its scale there, and what is added to its coordinates. */
export interface TransverseMercatorParameters {
  centralMeridianDegrees: number
  scale: number
  falseEastingMeters: number
  falseNorthingMeters: number
}

/** Tangent of the conformal latitude, from the tangent of the geodetic one. */
const conformalTangent = (tangent: number): number => {
  const sigma = Math.sinh(ECCENTRICITY * Math.atanh((ECCENTRICITY * tangent) / Math.hypot(1, tangent)))

  return tangent * Math.hypot(1, sigma) - sigma * Math.hypot(1, tangent)
}

/**
 * `[longitudeDegrees, latitudeDegrees]` to metres on the plane; NaN too far from the central meridian.
 *
 * @internal
 */
export const transverseMercatorForward = ([longitude, latitude]: [number, number], parameters: TransverseMercatorParameters): [number, number] => {
  const offsetDegrees = ((((longitude - parameters.centralMeridianDegrees + 180) % 360) + 360) % 360) - 180

  if (Math.abs(offsetDegrees) > MAXIMUM_LONGITUDE_OFFSET_DEGREES) return [Number.NaN, Number.NaN]

  const offset = offsetDegrees / DEGREES
  const tangent = conformalTangent(Math.tan(latitude / DEGREES))
  const northAngle = Math.atan2(tangent, Math.cos(offset))
  const eastAngle = Math.asinh(Math.sin(offset) / Math.hypot(tangent, Math.cos(offset)))
  let north = northAngle
  let east = eastAngle

  for (const [index, coefficient] of FORWARD_SERIES.entries()) {
    const multiple = 2 * (index + 1)

    north += coefficient * Math.sin(multiple * northAngle) * Math.cosh(multiple * eastAngle)
    east += coefficient * Math.cos(multiple * northAngle) * Math.sinh(multiple * eastAngle)
  }

  const radius = parameters.scale * RECTIFYING_RADIUS_METERS

  return [parameters.falseEastingMeters + radius * east, parameters.falseNorthingMeters + radius * north]
}

/**
 * Metres on the plane to `[longitudeDegrees, latitudeDegrees]`.
 *
 * @internal
 */
export const transverseMercatorInverse = ([easting, northing]: [number, number], parameters: TransverseMercatorParameters): [number, number] => {
  const radius = parameters.scale * RECTIFYING_RADIUS_METERS
  const north = (northing - parameters.falseNorthingMeters) / radius
  const east = (easting - parameters.falseEastingMeters) / radius
  let northAngle = north
  let eastAngle = east

  for (const [index, coefficient] of INVERSE_SERIES.entries()) {
    const multiple = 2 * (index + 1)

    northAngle -= coefficient * Math.sin(multiple * north) * Math.cosh(multiple * east)
    eastAngle -= coefficient * Math.cos(multiple * north) * Math.sinh(multiple * east)
  }

  const conformal = Math.sin(northAngle) / Math.hypot(Math.sinh(eastAngle), Math.cos(northAngle))
  let tangent = conformal

  // Newton's method on the conformal latitude (Karney 2011), which settles in two or three steps.
  for (let iteration = 0; iteration < LATITUDE_ITERATIONS; iteration++) {
    const estimate = conformalTangent(tangent)
    const squared = ECCENTRICITY * ECCENTRICITY

    tangent += (((conformal - estimate) / Math.hypot(1, estimate)) * (1 + (1 - squared) * tangent * tangent)) / ((1 - squared) * Math.hypot(1, tangent))
  }

  const longitude = parameters.centralMeridianDegrees + Math.atan2(Math.sinh(eastAngle), Math.cos(northAngle)) * DEGREES

  return [longitude, Math.atan(tangent) * DEGREES]
}
