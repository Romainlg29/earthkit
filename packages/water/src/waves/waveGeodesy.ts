import { Vector3 } from 'three'
import { earthCenteredToGeodetic, geodeticToEarthCentered, type GeodeticRadians } from '@earthkit/globe/geodesy'

/**
 * WGS84 semi-axes, metres.
 *
 * @internal
 */
export const EQUATORIAL_RADIUS_METERS = 6378137
const POLAR_RADIUS_METERS = 6356752.314245
const scratchOffset = new Vector3()

/**
 * Internal. The local east and north directions at a point given in ECEF metres, from the ellipsoid's normal there.
 * @example
 * // no-check
 * // const { east, north, up } = eastNorthAt(earthCenteredPoint) // unit vectors in ECEF
 */
export const eastNorthAt = (point: Vector3, target?: { east: Vector3; north: Vector3; up: Vector3 }): { east: Vector3; north: Vector3; up: Vector3 } => {
  const frame = target ?? { east: new Vector3(), north: new Vector3(), up: new Vector3() }
  const { east, north, up } = frame

  up.set(point.x / EQUATORIAL_RADIUS_METERS ** 2, point.y / EQUATORIAL_RADIUS_METERS ** 2, point.z / POLAR_RADIUS_METERS ** 2).normalize()
  east.set(-point.y, point.x, 0)
  // At a pole every direction is south: pick one.
  if (east.lengthSq() < 1e-6) east.set(0, 1, 0)

  east.normalize()
  north.crossVectors(up, east).normalize()

  return frame
}

/**
 * How far a point lies from `anchor` across `up`, metres: its distance along the ground, near the anchor.
 *
 * @internal
 * @hot
 */
export const horizontalDistance = (point: Vector3, anchor: Vector3, up: Vector3): number => {
  const offset = scratchOffset.copy(point).sub(anchor)
  const vertical = offset.dot(up)

  return Math.sqrt(Math.max(offset.lengthSq() - vertical * vertical, 0))
}

const scratchEarthCentered = new Float64Array(3)
const scratchGeodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }

/**
 * A geographic position (WGS84 degrees, metres above the ellipsoid) in ECEF metres, into `target`.
 * @example
 * import { earthCenteredFromGeographic } from '@earthkit/water/nodes'
 * import { Vector3 } from 'three'
 *
 * const point = earthCenteredFromGeographic(0.19, 49.71, 0, new Vector3())
 */
export const earthCenteredFromGeographic = (longitudeDegrees: number, latitudeDegrees: number, heightMeters: number, target: Vector3): Vector3 => {
  geodeticToEarthCentered((longitudeDegrees * Math.PI) / 180, (latitudeDegrees * Math.PI) / 180, heightMeters, scratchEarthCentered)

  return target.set(scratchEarthCentered[0]!, scratchEarthCentered[1]!, scratchEarthCentered[2]!)
}

/**
 * Internal. Geodetic latitude (radians) and height above the WGS84 ellipsoid (metres) of an ECEF point, to the millimetre (Bowring).
 * @example
 * // no-check
 * // const { latitude, height } = geodeticLatitudeAndHeight(earthCenteredPoint) // radians, metres
 */
export const geodeticLatitudeAndHeight = (point: Vector3): { latitude: number; height: number } => {
  const { latitude, heightMeters } = earthCenteredToGeodetic(point.x, point.y, point.z, scratchGeodetic)

  return { latitude, height: heightMeters }
}
