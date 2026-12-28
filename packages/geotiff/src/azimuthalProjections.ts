import {
  authalicArea,
  DEGREES,
  degreesEastOf,
  isometricLatitude,
  latitudeOfAuthalic,
  latitudeOfIsometric,
  parallelRadius,
  POLAR_AUTHALIC_AREA,
  SEMI_MAJOR_AXIS_METERS,
} from './ellipsoid.js'
import type { GeoTiffProjection } from './projections.js'

/** A plane touching the Earth at a position, away from the poles. */
export interface EqualAreaParameters {
  originLongitudeDegrees: number
  originLatitudeDegrees: number
  falseEastingMeters: number
  falseNorthingMeters: number
}

/** A plane over a pole, with the pole at its origin. */
export interface PolarParameters {
  /** The meridian that runs straight down the map from the north pole, or straight up from the south pole. */
  verticalMeridianDegrees: number
  /** The parallel at true scale, on the side of the pole. */
  trueScaleLatitudeDegrees: number
}

/**
 * Lambert's azimuthal equal-area projection, off the poles.
 *
 * @internal
 */
export const lambertAzimuthalEqualArea = (parameters: EqualAreaParameters): GeoTiffProjection => {
  const { originLongitudeDegrees, originLatitudeDegrees, falseEastingMeters, falseNorthingMeters } = parameters
  const authalicRadius = SEMI_MAJOR_AXIS_METERS * Math.sqrt(POLAR_AUTHALIC_AREA / 2)
  const originSine = authalicArea(originLatitudeDegrees) / POLAR_AUTHALIC_AREA
  const originCosine = Math.sqrt(1 - originSine * originSine)
  // Stretches the sphere of the same area so that the scale is true at the origin.
  const stretch = (SEMI_MAJOR_AXIS_METERS * parallelRadius(originLatitudeDegrees)) / (authalicRadius * originCosine)

  return {
    forward: ([longitude, latitude]) => {
      const offset = degreesEastOf(longitude, originLongitudeDegrees) / DEGREES
      const sine = authalicArea(latitude) / POLAR_AUTHALIC_AREA
      const cosine = Math.sqrt(Math.max(0, 1 - sine * sine))
      const radius = authalicRadius * Math.sqrt(2 / (1 + originSine * sine + originCosine * cosine * Math.cos(offset)))

      return [
        falseEastingMeters + radius * stretch * cosine * Math.sin(offset),
        falseNorthingMeters + (radius / stretch) * (originCosine * sine - originSine * cosine * Math.cos(offset)),
      ]
    },
    inverse: ([easting, northing]) => {
      const east = (easting - falseEastingMeters) / stretch
      const north = (northing - falseNorthingMeters) * stretch
      const distance = Math.hypot(east, north)

      if (distance === 0) return [originLongitudeDegrees, originLatitudeDegrees]

      // NaN past the edge of the disc that holds the whole Earth.
      const angle = 2 * Math.asin(distance / (2 * authalicRadius))
      const sine = Math.cos(angle) * originSine + (north * Math.sin(angle) * originCosine) / distance
      const offset = Math.atan2(east * Math.sin(angle), distance * originCosine * Math.cos(angle) - north * originSine * Math.sin(angle))

      return [originLongitudeDegrees + offset * DEGREES, latitudeOfAuthalic(Math.asin(sine))]
    },
  }
}

/**
 * The polar stereographic projection of the pole its true scale is near.
 *
 * @internal
 */
export const polarStereographic = ({ verticalMeridianDegrees, trueScaleLatitudeDegrees }: PolarParameters): GeoTiffProjection => {
  const pole = Math.sign(trueScaleLatitudeDegrees)
  const equatorRadius = SEMI_MAJOR_AXIS_METERS * parallelRadius(trueScaleLatitudeDegrees) * Math.exp(pole * isometricLatitude(trueScaleLatitudeDegrees))

  return {
    forward: ([longitude, latitude]) => {
      const radius = equatorRadius * Math.exp(-pole * isometricLatitude(latitude))
      const offset = degreesEastOf(longitude, verticalMeridianDegrees) / DEGREES

      return [radius * Math.sin(offset), -pole * radius * Math.cos(offset)]
    },
    inverse: ([easting, northing]) => [
      verticalMeridianDegrees + Math.atan2(easting, -pole * northing) * DEGREES,
      latitudeOfIsometric(-pole * Math.log(Math.hypot(easting, northing) / equatorRadius)),
    ],
  }
}
