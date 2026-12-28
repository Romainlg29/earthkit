import { DEGREES, WGS_84, type Ellipsoid } from './ellipsoid.js'
import type { GeoTiffProjection } from './projections.js'

const ARC_SECONDS = 3600 * DEGREES

type Position = readonly [x: number, y: number, z: number]

/** How to take a datum's positions to WGS 84: turned, scaled and moved about the Earth's centre (EPSG's position vector convention). */
export interface DatumShift {
  /** The datum's own. */
  ellipsoid: Ellipsoid
  translationMeters: Position
  rotationArcSeconds: Position
  scalePartsPerMillion: number
}

/** Longitude and latitude in degrees, on the ellipsoid's surface, to metres from the Earth's centre. */
const toGeocentric = (longitude: number, latitude: number, { semiMajorAxisMeters, eccentricitySquared }: Ellipsoid): Position => {
  const sine = Math.sin(latitude / DEGREES)
  const cosine = Math.cos(latitude / DEGREES)
  const normal = semiMajorAxisMeters / Math.sqrt(1 - eccentricitySquared * sine * sine)

  return [normal * cosine * Math.cos(longitude / DEGREES), normal * cosine * Math.sin(longitude / DEGREES), normal * (1 - eccentricitySquared) * sine]
}

/** Bowring's formula: exact to a micrometre this close to the surface. */
const toGeographic = ([x, y, z]: Position, { semiMajorAxisMeters, flattening, eccentricitySquared }: Ellipsoid): [number, number] => {
  const axisDistance = Math.hypot(x, y)
  const reduced = Math.atan2(z, (1 - flattening) * axisDistance)
  const latitude = Math.atan2(
    z + ((eccentricitySquared * semiMajorAxisMeters) / (1 - flattening)) * Math.sin(reduced) ** 3,
    axisDistance - eccentricitySquared * semiMajorAxisMeters * Math.cos(reduced) ** 3,
  )

  return [Math.atan2(y, x) * DEGREES, latitude * DEGREES]
}

/** Small turns about the three axes, the opposite ones undoing them to well under a millimetre. */
const rotate = ([x, y, z]: Position, [aboutX, aboutY, aboutZ]: Position): Position => [
  x - aboutZ * y + aboutY * z,
  aboutZ * x + y - aboutX * z,
  -aboutY * x + aboutX * y + z,
]

/**
 * A projection of a datum's own longitudes and latitudes, as one of WGS 84's.
 *
 * @internal
 */
export const onDatum = (shift: DatumShift, projection: GeoTiffProjection): GeoTiffProjection => {
  const { ellipsoid, translationMeters, rotationArcSeconds } = shift
  const [moveX, moveY, moveZ] = translationMeters
  const [turnX, turnY, turnZ] = rotationArcSeconds
  const turn: Position = [turnX / ARC_SECONDS, turnY / ARC_SECONDS, turnZ / ARC_SECONDS]
  const turnBack: Position = [-turn[0], -turn[1], -turn[2]]
  const scale = 1 + shift.scalePartsPerMillion / 1e6

  return {
    forward: ([longitude, latitude]) => {
      const [x, y, z] = toGeocentric(longitude, latitude, WGS_84)
      const position = rotate([(x - moveX) / scale, (y - moveY) / scale, (z - moveZ) / scale], turnBack)

      return projection.forward(toGeographic(position, ellipsoid))
    },
    inverse: coordinates => {
      const [longitude = Number.NaN, latitude = Number.NaN] = projection.inverse(coordinates)
      const [x, y, z] = rotate(toGeocentric(longitude, latitude, ellipsoid), turn)

      return toGeographic([x * scale + moveX, y * scale + moveY, z * scale + moveZ], WGS_84)
    },
  }
}
