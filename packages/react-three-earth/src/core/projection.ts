import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Ray, Sphere, Vector3 } from 'three'

import { wrapLongitudeDegrees } from '../view/webMercatorShared.js'

/** A point on the screen, in CSS pixels from the canvas's top-left corner. */
export interface ScreenPosition {
  xPixels: number
  yPixels: number
}

/** Where a geographic position lands on the screen. */
export interface ProjectedPosition extends ScreenPosition {
  /** In front of the camera, inside the viewport and not behind the globe's horizon. */
  visible: boolean
}

const scaledCamera = new Vector3()
const closestPoint = new Vector3()
const unitRay = new Ray()
const unitSphere = new Sphere(new Vector3(), 1)

/**
 * The first point where `ray` meets the WGS84 ellipsoid, written into `target`; null when it misses. 3DTilesRenderer's
 * `intersectRay` spreads the radius into each of its two scale matrices, which allocates on every call.
 *
 * @internal
 * @hot
 */
export const intersectEllipsoid = (ray: Ray, target: Vector3): Vector3 | null => {
  const radius = WGS84_ELLIPSOID.radius

  unitRay.origin.copy(ray.origin).divide(radius)
  unitRay.direction.copy(ray.direction).divide(radius).normalize()

  return unitRay.intersectSphere(unitSphere, target) === null ? null : target.multiply(radius)
}

/**
 * The ellipsoid point where `ray` meets the WGS84 ellipsoid, or, when it misses, the surface point under
 * the ray's closest approach to the Earth: about where the ray grazes the horizon. Returns null only when
 * the ray points away from the Earth.
 *
 * @internal
 * @hot
 */
export const intersectEllipsoidOrHorizon = (ray: Ray, target: Vector3): Vector3 | null => {
  if (intersectEllipsoid(ray, target) !== null) return target

  const along = -ray.origin.dot(ray.direction)

  if (along <= 0) return null

  ray.at(along, closestPoint)
  WGS84_ELLIPSOID.getPositionToSurfacePoint(closestPoint, target)

  return target
}

const horizonCenter = new Vector3()
const horizonAxisU = new Vector3()
const horizonAxisV = new Vector3()

/**
 * A point of the WGS84 ellipsoid's outline as seen from `cameraPosition` (the horizon of a smooth Earth),
 * at `angleRadians` around it. Null when the camera is inside the ellipsoid. Exact: tangency survives the
 * scaling that turns the ellipsoid into the unit sphere, where the outline is a circle.
 *
 * @internal
 */
export const ellipsoidHorizonPoint = (cameraPosition: Vector3, angleRadians: number, target: Vector3): Vector3 | null => {
  const radius = WGS84_ELLIPSOID.radius

  scaledCamera.copy(cameraPosition).divide(radius)
  const distanceSquared = scaledCamera.lengthSq()

  if (distanceSquared <= 1) return null

  horizonCenter.copy(scaledCamera).divideScalar(distanceSquared)
  const circleRadius = Math.sqrt(1 - 1 / distanceSquared)

  // Two axes across the camera direction.
  horizonAxisU.set(0, 0, 1).cross(scaledCamera)
  if (horizonAxisU.lengthSq() < 1e-12) horizonAxisU.set(1, 0, 0).cross(scaledCamera)

  horizonAxisU.normalize()
  horizonAxisV.crossVectors(scaledCamera, horizonAxisU).normalize()

  return target
    .copy(horizonCenter)
    .addScaledVector(horizonAxisU, circleRadius * Math.cos(angleRadians))
    .addScaledVector(horizonAxisV, circleRadius * Math.sin(angleRadians))
    .multiply(radius)
}

/**
 * A local frame: unit, orthogonal east, north and up directions.
 *
 * @internal
 */
export interface LocalFrame {
  east: Vector3
  north: Vector3
  up: Vector3
}

/** @internal */
export interface HeadingAndPitch {
  headingRadians: number
  pitchRadians: number
}

/**
 * Heading (clockwise from north) and pitch (below the horizon, negative looks down) of a camera, in
 * radians, in a local frame. Looking steeply down or up, the heading comes from screen-up, so it stays
 * defined when looking straight down. Written into `target`, which it returns.
 *
 * @internal
 * @hot
 */
export const headingAndPitch = (forward: Vector3, cameraUp: Vector3, frame: Readonly<LocalFrame>, target: HeadingAndPitch): HeadingAndPitch => {
  const { east, north, up } = frame
  const pitchRadians = Math.asin(Math.min(1, Math.max(-1, forward.dot(up))))
  // Screen-up leans along the heading when looking down, against it when looking up.
  const steep = Math.abs(pitchRadians) > Math.PI / 4
  const sign = pitchRadians < 0 ? 1 : -1
  const eastward = steep ? sign * cameraUp.dot(east) : forward.dot(east)
  const northward = steep ? sign * cameraUp.dot(north) : forward.dot(north)

  target.headingRadians = Math.atan2(eastward, northward)
  target.pitchRadians = pitchRadians

  return target
}

export { wrapLongitudeDegrees }
