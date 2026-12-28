// The transverse Mercator projection (UTM and national grids) by Krüger's series to the fourth order: under a millimetre within a zone.
import { conformalTangent, DEGREES, degreesEastOf, geodeticTangent, WGS_84, type Ellipsoid } from './ellipsoid.js'
import type { GeoTiffProjection } from './projections.js'

/** Past this many degrees from the central meridian the series drifts, and the plane folds. */
const MAXIMUM_LONGITUDE_OFFSET_DEGREES = 45

/** The meridian the plane is centred on, its scale there, and what is added to its coordinates. */
export interface TransverseMercatorParameters {
  centralMeridianDegrees: number
  /** Where the northing is the false one. Default: the equator. */
  originLatitudeDegrees?: number
  scale: number
  falseEastingMeters: number
  falseNorthingMeters: number
}

interface KrugerSeries {
  rectifyingRadiusMeters: number
  forward: readonly number[]
  inverse: readonly number[]
}

const krugerSeries = ({ semiMajorAxisMeters, flattening }: Ellipsoid): KrugerSeries => {
  const n1 = flattening / (2 - flattening)
  const n2 = n1 * n1
  const n3 = n2 * n1
  const n4 = n3 * n1

  return {
    rectifyingRadiusMeters: (semiMajorAxisMeters / (1 + n1)) * (1 + n2 / 4 + n4 / 64),
    forward: [
      n1 / 2 - (2 / 3) * n2 + (5 / 16) * n3 + (41 / 180) * n4,
      (13 / 48) * n2 - (3 / 5) * n3 + (557 / 1440) * n4,
      (61 / 240) * n3 - (103 / 140) * n4,
      (49561 / 161280) * n4,
    ],
    inverse: [
      n1 / 2 - (2 / 3) * n2 + (37 / 96) * n3 - (1 / 360) * n4,
      (1 / 48) * n2 + (1 / 15) * n3 - (437 / 1440) * n4,
      (17 / 480) * n3 - (37 / 840) * n4,
      (4397 / 161280) * n4,
    ],
  }
}

/**
 * The transverse Mercator projection, NaN too far from its central meridian.
 *
 * @internal
 */
export const transverseMercator = (parameters: TransverseMercatorParameters, ellipsoid: Ellipsoid = WGS_84): GeoTiffProjection => {
  const { centralMeridianDegrees, originLatitudeDegrees = 0, scale, falseEastingMeters, falseNorthingMeters } = parameters
  const series = krugerSeries(ellipsoid)
  const radius = scale * series.rectifyingRadiusMeters

  /** Metres east of the central meridian and north of the equator. */
  const project = (longitude: number, latitude: number): [number, number] => {
    const offsetDegrees = degreesEastOf(longitude, centralMeridianDegrees)

    if (Math.abs(offsetDegrees) > MAXIMUM_LONGITUDE_OFFSET_DEGREES) return [Number.NaN, Number.NaN]

    const offset = offsetDegrees / DEGREES
    const tangent = conformalTangent(Math.tan(latitude / DEGREES), ellipsoid)
    const northAngle = Math.atan2(tangent, Math.cos(offset))
    const eastAngle = Math.asinh(Math.sin(offset) / Math.hypot(tangent, Math.cos(offset)))
    let north = northAngle
    let east = eastAngle

    for (const [index, coefficient] of series.forward.entries()) {
      const multiple = 2 * (index + 1)

      north += coefficient * Math.sin(multiple * northAngle) * Math.cosh(multiple * eastAngle)
      east += coefficient * Math.cos(multiple * northAngle) * Math.sinh(multiple * eastAngle)
    }

    return [radius * east, radius * north]
  }

  const equatorNorthing = falseNorthingMeters - project(centralMeridianDegrees, originLatitudeDegrees)[1]

  return {
    forward: ([longitude, latitude]) => {
      const [east, north] = project(longitude, latitude)

      return [falseEastingMeters + east, equatorNorthing + north]
    },
    inverse: ([easting, northing]) => {
      const north = (northing - equatorNorthing) / radius
      const east = (easting - falseEastingMeters) / radius
      let northAngle = north
      let eastAngle = east

      for (const [index, coefficient] of series.inverse.entries()) {
        const multiple = 2 * (index + 1)

        northAngle -= coefficient * Math.sin(multiple * north) * Math.cosh(multiple * east)
        eastAngle -= coefficient * Math.cos(multiple * north) * Math.sinh(multiple * east)
      }

      const conformal = Math.sin(northAngle) / Math.hypot(Math.sinh(eastAngle), Math.cos(northAngle))
      const longitude = centralMeridianDegrees + Math.atan2(Math.sinh(eastAngle), Math.cos(northAngle)) * DEGREES

      return [longitude, Math.atan(geodeticTangent(conformal, ellipsoid)) * DEGREES]
    },
  }
}
