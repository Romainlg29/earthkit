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

/** A cone cutting the Earth along two parallels, and the position whose coordinates are the false easting and northing. */
export interface ConicParameters {
  originLongitudeDegrees: number
  originLatitudeDegrees: number
  /** The two parallels at true scale, neither the same nor opposite. */
  standardParallelsDegrees: readonly [number, number]
  falseEastingMeters: number
  falseNorthingMeters: number
}

/** How a conic spaces its parallels: the only thing that sets one apart from another. */
interface ParallelSpacing {
  /** The cone's angle for one degree of longitude, negative when it opens to the north. */
  coneConstant: number
  /** Metres from the cone's tip, of the sign of `coneConstant`. */
  radiusOfLatitude(latitudeDegrees: number): number
  latitudeOfRadius(radiusMeters: number): number
}

const conic = (parameters: ConicParameters, { coneConstant, radiusOfLatitude, latitudeOfRadius }: ParallelSpacing): GeoTiffProjection => {
  const { originLongitudeDegrees, falseEastingMeters } = parameters
  const originRadius = radiusOfLatitude(parameters.originLatitudeDegrees)
  const tipNorthing = parameters.falseNorthingMeters + originRadius
  const side = Math.sign(coneConstant)

  return {
    forward: ([longitude, latitude]) => {
      const radius = radiusOfLatitude(latitude)
      const angle = (coneConstant * degreesEastOf(longitude, originLongitudeDegrees)) / DEGREES

      return [falseEastingMeters + radius * Math.sin(angle), tipNorthing - radius * Math.cos(angle)]
    },
    inverse: ([easting, northing]) => {
      const east = side * (easting - falseEastingMeters)
      const south = side * (tipNorthing - northing)
      const offsetDegrees = (Math.atan2(east, south) / coneConstant) * DEGREES

      // The unrolled cone leaves a wedge of the plane that is nowhere on Earth.
      if (Math.abs(offsetDegrees) > 180) return [Number.NaN, Number.NaN]

      return [originLongitudeDegrees + offsetDegrees, latitudeOfRadius(side * Math.hypot(east, south))]
    },
  }
}

/**
 * Lambert's conformal conic with two standard parallels.
 *
 * @internal
 */
export const lambertConformalConic = (parameters: ConicParameters): GeoTiffProjection => {
  const [first, second] = parameters.standardParallelsDegrees
  const coneConstant = Math.log(parallelRadius(first) / parallelRadius(second)) / (isometricLatitude(second) - isometricLatitude(first))
  const equatorRadius = (SEMI_MAJOR_AXIS_METERS * parallelRadius(first) * Math.exp(coneConstant * isometricLatitude(first))) / coneConstant

  return conic(parameters, {
    coneConstant,
    radiusOfLatitude: latitude => equatorRadius * Math.exp(-coneConstant * isometricLatitude(latitude)),
    latitudeOfRadius: radius => latitudeOfIsometric(-Math.log(radius / equatorRadius) / coneConstant),
  })
}

/**
 * Albers' equal-area conic.
 *
 * @internal
 */
export const albersEqualArea = (parameters: ConicParameters): GeoTiffProjection => {
  const [first, second] = parameters.standardParallelsDegrees
  const firstRadius = parallelRadius(first)
  const coneConstant = (firstRadius ** 2 - parallelRadius(second) ** 2) / (authalicArea(second) - authalicArea(first))
  const tipArea = firstRadius ** 2 + coneConstant * authalicArea(first)

  return conic(parameters, {
    coneConstant,
    radiusOfLatitude: latitude => (SEMI_MAJOR_AXIS_METERS * Math.sqrt(tipArea - coneConstant * authalicArea(latitude))) / coneConstant,
    latitudeOfRadius: radius => {
      const area = (tipArea - ((radius * coneConstant) / SEMI_MAJOR_AXIS_METERS) ** 2) / coneConstant

      return latitudeOfAuthalic(Math.asin(area / POLAR_AUTHALIC_AREA))
    },
  })
}
