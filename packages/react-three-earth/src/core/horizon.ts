import { Vector3 } from 'three'

import { WGS84_SEMI_MAJOR_AXIS_METERS, WGS84_SEMI_MINOR_AXIS_METERS } from './geodesy.js'

/** Its own, not `3d-tiles-renderer`'s: the geodesy entry point, for apps without a globe, then leaves that package out. */
const WGS84_RADII_METERS = /*#__PURE__*/ new Vector3(WGS84_SEMI_MAJOR_AXIS_METERS, WGS84_SEMI_MAJOR_AXIS_METERS, WGS84_SEMI_MINOR_AXIS_METERS)
const scaledCamera = /*#__PURE__*/ new Vector3()
const scaledPoint = /*#__PURE__*/ new Vector3()

/**
 * True when the WGS84 ellipsoid hides `point` from `cameraPosition` (both ECEF metres): the point lies
 * beyond the horizon. Exact for points on the ellipsoid, conservative for points above it. Terrain is not
 * taken into account. From Cesium's ellipsoidal occluder: in a frame where the ellipsoid is the unit sphere,
 * a point is hidden when it is behind the horizon plane and inside the cone that the sphere casts.
 *
 * @example
 * ```ts
 * import { isOccludedByEllipsoid } from '@earthkit/globe/geodesy'
 *
 * import { Vector3 } from 'three'
 *
 * // Hide a marker on the far side of the Earth.
 * const camera = new Vector3(6_378_137 + 1_000_000, 0, 0)
 * const marker = new Vector3(-6_378_137, 0, 0)
 * const hidden = isOccludedByEllipsoid(camera, marker) // true
 * ```
 */
export const isOccludedByEllipsoid = (cameraPosition: Vector3, point: Vector3): boolean => {
  scaledCamera.copy(cameraPosition).divide(WGS84_RADII_METERS)
  scaledPoint.copy(point).divide(WGS84_RADII_METERS)
  const horizonDistanceSquared = scaledCamera.lengthSq() - 1

  if (horizonDistanceSquared <= 0) return false // the camera is inside the ellipsoid

  const toPoint = scaledPoint.sub(scaledCamera)
  const alongCamera = -toPoint.dot(scaledCamera)

  return alongCamera > horizonDistanceSquared && (alongCamera * alongCamera) / toPoint.lengthSq() > horizonDistanceSquared
}
