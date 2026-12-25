import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import type { Vector3 } from 'three'

/** A geodetic position: radians, and metres above the ellipsoid. */
export interface GeodeticPlace {
  longitudeRadians: number
  latitudeRadians: number
  heightMeters: number
}

/**
 * The ECEF position of a geodetic one, written to `target`. 3DTilesRenderer's `getCartographicToPosition` with its numbers
 * kept in place: called for every moving object, it allocated each one it passed on.
 *
 * @internal
 * @hot
 */
export const placeOnGlobe = ({ longitudeRadians, latitudeRadians, heightMeters }: Readonly<GeodeticPlace>, target: Vector3): Vector3 => {
  const { x: equatorialRadius, z: polarRadius } = WGS84_ELLIPSOID.radius
  const cosine = Math.cos(latitudeRadians)
  const sine = Math.sin(latitudeRadians)
  const equatorialSquared = equatorialRadius * equatorialRadius
  const polarSquared = polarRadius * polarRadius
  const gamma = Math.sqrt(equatorialSquared * cosine * cosine + polarSquared * sine * sine)
  const across = (equatorialSquared / gamma + heightMeters) * cosine

  target.x = across * Math.cos(longitudeRadians)
  target.y = across * Math.sin(longitudeRadians)
  target.z = (polarSquared / gamma + heightMeters) * sine

  return target
}
