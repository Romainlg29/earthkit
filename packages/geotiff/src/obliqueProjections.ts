// The Dutch and Swiss projections: the ellipsoid laid on a sphere that fits it best at the grid's origin (Gauss' conformal sphere), then
// that sphere, turned to put the origin on its equator, on a plane or a cylinder.
import { DEGREES, degreesEastOf, isometricLatitude, latitudeOfIsometric, type Ellipsoid } from './ellipsoid.js'
import type { GeoTiffProjection } from './projections.js'

/** A plane or cylinder touching the Earth at a position, the scale there, and its coordinates. */
export interface ObliqueParameters {
  originLongitudeDegrees: number
  originLatitudeDegrees: number
  scale: number
  falseEastingMeters: number
  falseNorthingMeters: number
}

/** A point of the unit sphere: its share towards the origin, east of it and north of it. */
type Direction = readonly [towards: number, east: number, north: number]

/** What sets one oblique projection apart from another, on a sphere of radius 1. */
interface SphereProjection {
  flatten(direction: Direction): [x: number, y: number]
  raise(x: number, y: number): Direction
}

const oblique = (parameters: ObliqueParameters, ellipsoid: Ellipsoid, { flatten, raise }: SphereProjection): GeoTiffProjection => {
  const { originLongitudeDegrees, originLatitudeDegrees, falseEastingMeters, falseNorthingMeters } = parameters
  const { semiMajorAxisMeters, eccentricitySquared } = ellipsoid
  const sine = Math.sin(originLatitudeDegrees / DEGREES)
  const cosine = Math.cos(originLatitudeDegrees / DEGREES)
  const radius = (parameters.scale * semiMajorAxisMeters * Math.sqrt(1 - eccentricitySquared)) / (1 - eccentricitySquared * sine * sine)
  /** Degrees of longitude on the sphere for one on the ellipsoid. */
  const stretch = Math.sqrt(1 + (eccentricitySquared * cosine ** 4) / (1 - eccentricitySquared))
  const originSine = sine / stretch
  const originCosine = Math.sqrt(1 - originSine * originSine)
  const isometricOffset = Math.atanh(originSine) - stretch * isometricLatitude(originLatitudeDegrees, ellipsoid)

  return {
    forward: ([longitude, latitude]) => {
      const offset = (stretch * degreesEastOf(longitude, originLongitudeDegrees)) / DEGREES
      const height = Math.tanh(stretch * isometricLatitude(latitude, ellipsoid) + isometricOffset)
      const parallel = Math.sqrt(1 - height * height)
      const towards = parallel * Math.cos(offset) * originCosine + height * originSine

      // The far half of the Earth, where the plane goes to infinity and the cylinder meets itself.
      if (towards <= 0) return [Number.NaN, Number.NaN]

      const [x, y] = flatten([towards, parallel * Math.sin(offset), height * originCosine - parallel * Math.cos(offset) * originSine])

      return [falseEastingMeters + radius * x, falseNorthingMeters + radius * y]
    },
    inverse: ([easting, northing]) => {
      const [towards, east, north] = raise((easting - falseEastingMeters) / radius, (northing - falseNorthingMeters) / radius)

      if (towards <= 0) return [Number.NaN, Number.NaN]

      const offset = Math.atan2(east, towards * originCosine - north * originSine)
      const isometric = Math.atanh(towards * originSine + north * originCosine)

      return [originLongitudeDegrees + (offset / stretch) * DEGREES, latitudeOfIsometric((isometric - isometricOffset) / stretch, ellipsoid)]
    },
  }
}

/**
 * The oblique stereographic projection of the Dutch grid.
 *
 * @internal
 */
export const obliqueStereographic = (parameters: ObliqueParameters, ellipsoid: Ellipsoid): GeoTiffProjection =>
  oblique(parameters, ellipsoid, {
    flatten: ([towards, east, north]) => [(2 * east) / (1 + towards), (2 * north) / (1 + towards)],
    raise: (x, y) => {
      const spread = (x * x + y * y) / 4

      return [(1 - spread) / (1 + spread), x / (1 + spread), y / (1 + spread)]
    },
  })

/**
 * The oblique Mercator projection of the Swiss grids.
 *
 * @internal
 */
export const swissObliqueMercator = (parameters: ObliqueParameters, ellipsoid: Ellipsoid): GeoTiffProjection =>
  oblique(parameters, ellipsoid, {
    flatten: ([towards, east, north]) => [Math.atan2(east, towards), Math.atanh(north)],
    // Past half a turn, the cylinder would start again at the origin.
    raise: (x, y) => [Math.cos(Math.min(Math.abs(x), Math.PI)) / Math.cosh(y), Math.sin(x) / Math.cosh(y), Math.tanh(y)],
  })
