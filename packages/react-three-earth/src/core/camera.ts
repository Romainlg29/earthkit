import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Matrix4, Vector3, type Camera } from 'three'

import type { GeographicTuple } from './geographicTuple.js'
import { placeOnGlobe, type GeodeticPlace } from './placeOnGlobe.js'

/**
 * Where `setCameraView` puts a camera: the point looked at and the camera's distance, heading and pitch.
 */
export interface CameraView {
  /** The point looked at, `[longitudeDegrees, latitudeDegrees, heightMeters?]` (height above the ellipsoid, default 0). */
  center: GeographicTuple
  /** Distance from the camera to that point. */
  distanceMeters: number
  /** Compass direction the camera faces, clockwise from north. Default: 0. */
  headingDegrees?: number
  /** Angle below the horizon, negative looks down. Default: -45. */
  pitchDegrees?: number
}

/** A longitude-latitude box. It crosses the antimeridian when `westDegrees` is greater than `eastDegrees`. */
export interface GeographicBounds {
  westDegrees: number
  southDegrees: number
  eastDegrees: number
  northDegrees: number
}

const target = new Vector3()
const east = new Vector3()
const north = new Vector3()
const up = new Vector3()
const forward = new Vector3()
const right = new Vector3()
const cameraUp = new Vector3()
const backward = new Vector3()
const basis = new Matrix4()
const viewPlacement: CameraPlacement = { target, east, north, up, headingRadians: 0, pitchRadians: 0, distanceMeters: 0 }

/**
 * Places a camera looking at a point on Earth, in ECEF meters.
 *
 * @example
 * ```ts
 * import { setCameraView } from '@earthkit/globe'
 * import { PerspectiveCamera } from 'three'
 *
 * const camera = new PerspectiveCamera()
 * setCameraView(camera, { center: [7.66, 45.93, 4000], distanceMeters: 20000, headingDegrees: 30, pitchDegrees: -30 })
 * ```
 */
export const setCameraView = (
  camera: Camera,
  { center: [longitudeDegrees, latitudeDegrees, heightMeters = 0], distanceMeters, headingDegrees = 0, pitchDegrees = -45 }: CameraView,
): void => {
  const latitude = MathUtils.degToRad(latitudeDegrees)
  const longitude = MathUtils.degToRad(longitudeDegrees)
  const heading = MathUtils.degToRad(headingDegrees)
  const pitch = MathUtils.degToRad(pitchDegrees)

  WGS84_ELLIPSOID.getCartographicToPosition(latitude, longitude, heightMeters, target)
  WGS84_ELLIPSOID.getEastNorthUpAxes(latitude, longitude, east, north, up)
  viewPlacement.headingRadians = heading
  viewPlacement.pitchRadians = pitch
  viewPlacement.distanceMeters = distanceMeters
  placeCameraAround(camera, viewPlacement)
}

/**
 * Where `placeCameraAround` puts a camera: `distanceMeters` from `target`, facing it from `headingRadians` (clockwise
 * from `north`) and `pitchRadians` (below the horizon, negative looks down), in the frame `east`, `north`, `up` (unit,
 * orthogonal). Keep one per call site and change its fields, so a per-frame placement allocates nothing.
 */
export interface CameraPlacement {
  target: Vector3
  east: Vector3
  north: Vector3
  up: Vector3
  headingRadians: number
  pitchRadians: number
  distanceMeters: number
}

/**
 * Places a camera as `placement` says: `distanceMeters` from `target`, facing it from a heading and a pitch in the frame
 * `east`, `north`, `up`. Unlike `lookAt`, it stays well defined looking straight down: screen-up then points along the
 * heading. Sets `camera.up` to `up`.
 *
 * @example
 * ```ts
 * import { placeCameraAround, toCartesian } from '@earthkit/globe'
 * import { PerspectiveCamera, Vector3 } from 'three'
 *
 * const camera = new PerspectiveCamera()
 * const target = toCartesian([0, 0])
 * // At the equator and the prime meridian, east is +y, north is +z and up is +x in ECEF
 * placeCameraAround(camera, {
 *   target,
 *   east: new Vector3(0, 1, 0),
 *   north: new Vector3(0, 0, 1),
 *   up: new Vector3(1, 0, 0),
 *   headingRadians: 0,
 *   pitchRadians: -Math.PI / 4,
 *   distanceMeters: 10000,
 * })
 * ```
 */
export const placeCameraAround = (camera: Camera, placement: Readonly<CameraPlacement>): void => {
  const { target, east, north, up, headingRadians, pitchRadians, distanceMeters } = placement
  // The heading on the ground, then tipped down by the pitch.
  const horizontal = right.copy(north).multiplyScalar(Math.cos(headingRadians)).addScaledVector(east, Math.sin(headingRadians))

  forward.copy(horizontal).multiplyScalar(Math.cos(pitchRadians)).addScaledVector(up, Math.sin(pitchRadians))
  cameraUp.copy(horizontal).multiplyScalar(-Math.sin(pitchRadians)).addScaledVector(up, Math.cos(pitchRadians))
  right.crossVectors(forward, cameraUp)
  backward.copy(forward).negate()
  camera.quaternion.setFromRotationMatrix(basis.makeBasis(right, cameraUp, backward))
  camera.position.copy(target).addScaledVector(forward, -distanceMeters)
  camera.up.copy(up)
  camera.updateMatrixWorld()
}

/** Scratch: the numbers go in an object, as V8 allocates each fraction passed to a function it does not inline. */
const place: GeodeticPlace = { longitudeRadians: 0, latitudeRadians: 0, heightMeters: 0 }

/**
 * Converts geographic coordinates to ECEF meters (WGS84).
 *
 * @example
 * ```ts
 * import { toCartesian } from '@earthkit/globe'
 *
 * const summit = toCartesian([86.925, 27.988, 8849])
 * console.log(summit.length())
 * ```
 */
export const toCartesian = (position: GeographicTuple, result = new Vector3()): Vector3 => {
  place.longitudeRadians = MathUtils.degToRad(position[0])
  place.latitudeRadians = MathUtils.degToRad(position[1])
  place.heightMeters = position[2] ?? 0

  return placeOnGlobe(place, result)
}
