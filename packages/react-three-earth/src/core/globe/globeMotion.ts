import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Quaternion, Ray, Vector3, type Camera, type PerspectiveCamera } from 'three'

/**
 * The camera moves of the globe controller, on the WGS84 ellipsoid around the scene's origin: each takes the camera
 * and the input of one frame, and moves it in place. No allocation: they run on every pointer move.
 */

/** The ellipsoid's largest radius (equatorial), in metres. */
export const EARTH_RADIUS_METERS = Math.max(WGS84_ELLIPSOID.radius.x, WGS84_ELLIPSOID.radius.y, WGS84_ELLIPSOID.radius.z)
/** A zoom-out step rises at least by this share of the camera's distance to the point under the pointer, times the step's share. */
const MINIMUM_RISE_SHARE_OF_DISTANCE = 0.25
/** The far plane sees mountains over the horizon from a camera at least this high, in metres. */
const MINIMUM_HORIZON_ELEVATION_METERS = 2550

const sphere = { radius: 1 }
const turn = new Quaternion()
const hit = new Vector3()
const from = new Vector3()
const to = new Vector3()
const up = new Vector3()
const forward = new Vector3()
const cameraUp = new Vector3()
const ray = new Ray()
// 3d-tiles-renderer's `getPositionToCartographic` writes the fields `lat`, `lon` and `height`
const cartographic = { ['lat']: 0, lon: 0, height: 0 }

/** Turns the camera about the Earth's centre: its height and its angles to the ground hold. */
const turnAboutCenter = (camera: Camera, rotation: Quaternion): void => {
  camera.position.applyQuaternion(rotation)
  camera.quaternion.premultiply(rotation)
}

/**
 * Where a ray meets the sphere about the Earth's centre with this radius, the nearest crossing. A ray that passes beside
 * it gives the sphere's horizon seen from the ray's origin, in the ray's direction, so a drag past the edge of the globe
 * keeps turning it. From inside the sphere (a camera in a valley, below a grabbed summit) the ray meets a sphere just
 * below its origin instead: its far crossing would be across the planet.
 */
export const intersectSphereOrHorizon = (sceneRay: Ray, radiusMeters: number, target: Vector3): Vector3 => {
  const originRadius = sceneRay.origin.length()

  sphere.radius = originRadius > radiusMeters ? radiusMeters : originRadius * (1 - 1e-7)
  if (intersectNear(sceneRay, sphere.radius, target)) return target

  // The horizon: the sphere's point at angle acos(r / |origin|) from the origin's direction, towards the ray.
  up.copy(sceneRay.origin).divideScalar(originRadius)
  forward.copy(sceneRay.direction).addScaledVector(up, -sceneRay.direction.dot(up))
  // A ray straight up has no direction along the ground: any horizon point will do.
  if (forward.lengthSq() < 1e-12 && forward.set(1, 0, 0).cross(up).lengthSq() < 1e-6) forward.set(0, 1, 0).cross(up)

  forward.normalize()
  const cosine = sphere.radius / originRadius

  return target
    .copy(up)
    .multiplyScalar(cosine)
    .addScaledVector(forward, Math.sqrt(Math.max(1 - cosine * cosine, 0)))
    .multiplyScalar(sphere.radius)
}

/** The ray's first crossing of the sphere about the centre, ahead of its origin; false when it misses it. */
const intersectNear = (sceneRay: Ray, radiusMeters: number, target: Vector3): boolean => {
  const halfLinear = sceneRay.origin.dot(sceneRay.direction)
  const constant = sceneRay.origin.lengthSq() - radiusMeters * radiusMeters
  const discriminant = halfLinear * halfLinear - constant

  if (discriminant < 0) return false

  const root = Math.sqrt(discriminant)
  const distance = -halfLinear - root >= 0 ? -halfLinear - root : -halfLinear + root

  if (distance < 0) return false

  sceneRay.at(distance, target)

  return true
}

/**
 * A drag's step: turns the camera about the Earth's centre so the grabbed point lies on the pointer's ray again (on the
 * sphere through it, so a grabbed summit stays under the pointer, not the sea level below it).
 */
export const dragGlobe = (camera: Camera, grabbedPoint: Vector3, pointerRay: Ray, appliedRotation?: Quaternion): void => {
  intersectSphereOrHorizon(pointerRay, grabbedPoint.length(), hit)
  turn.setFromUnitVectors(from.copy(hit).normalize(), to.copy(grabbedPoint).normalize())
  turnAboutCenter(camera, turn)
  camera.updateMatrixWorld()
  appliedRotation?.copy(turn)
}

/**
 * The angular velocity of a turn about the Earth's centre that took `deltaSeconds`, into `target`: along the turn's axis,
 * its length in radians per second.
 */
export const angularVelocityOf = (rotation: Quaternion, deltaSeconds: number, target: Vector3): Vector3 => {
  // The shorter way round: q and -q are the same turn.
  const sign = rotation.w < 0 ? -1 : 1
  const halfSine = Math.hypot(rotation.x, rotation.y, rotation.z)

  if (halfSine < 1e-12 || deltaSeconds <= 0) return target.set(0, 0, 0)

  const angle = 2 * Math.atan2(halfSine, sign * rotation.w)

  return target.set(rotation.x, rotation.y, rotation.z).multiplyScalar((sign * angle) / (halfSine * deltaSeconds))
}

/** Turns the camera about the Earth's centre at `angularVelocity` (radians per second along its axis) for `seconds`. */
export const spinAboutCenter = (camera: Camera, angularVelocity: Vector3, seconds: number): void => {
  const speed = angularVelocity.length()

  if (speed === 0) return

  turn.setFromAxisAngle(from.copy(angularVelocity).divideScalar(speed), speed * seconds)
  turnAboutCenter(camera, turn)
  camera.updateMatrixWorld()
}

/**
 * The share of a velocity left after `deltaSeconds` of damping that keeps `1 - dampingPerFrame` of it every sixtieth of a
 * second, whatever the frame rate.
 */
export const dampingRetention = (dampingPerFrame: number, deltaSeconds: number): number => {
  return (1 - MathUtils.clamp(dampingPerFrame, 0, 1)) ** (deltaSeconds * 60)
}

/**
 * A zoom-in step: along the line to the point under the pointer (which stays under it), by `share` of the distance
 * left above `minimumDistanceMeters` from it.
 */
export const zoomTowards = (camera: Camera, point: Vector3, share: number, minimumDistanceMeters: number): void => {
  const distance = camera.position.distanceTo(point)
  const room = Math.max(distance - minimumDistanceMeters, 0)

  if (room === 0) return

  const step = Math.min(share, 1) * room

  camera.position.addScaledVector(from.subVectors(point, camera.position).normalize(), step)
  camera.updateMatrixWorld()
}

const zoomStart = new Vector3()
const zoomAlong = new Vector3()
const zoomRay = new Ray()
const carry = new Quaternion()

/**
 * A zoom step on the globe: `zoomTowards` the point under the pointer (away from it for a negative `share`), keeping the
 * camera's angles to the ground. The camera turns with the ground it crossed (about the Earth's centre), so a north-up
 * view looking down does not come down tilted, then turns about the centre to bring the point back under the pointer,
 * using the ray's crossing with the sphere through the point; a ray that misses that sphere keeps the plain step.
 */
export const zoomTowardsOnGlobe = (camera: Camera, point: Vector3, share: number, minimumDistanceMeters: number): void => {
  zoomStart.copy(camera.position)
  zoomAlong.subVectors(point, camera.position)
  if (zoomAlong.lengthSq() === 0) return

  zoomAlong.normalize()
  zoomTowards(camera, point, share, minimumDistanceMeters)
  if (zoomStart.equals(camera.position)) return

  const distanceLeft = camera.position.distanceTo(point)

  carry.setFromUnitVectors(zoomStart.normalize(), zoomRay.origin.copy(camera.position).normalize())
  zoomAlong.applyQuaternion(carry)
  // The carried pointer ray against the sphere through the point: the crossing nearest the distance left.
  const pointRadius = point.length()
  const halfLinear = camera.position.dot(zoomAlong)
  const discriminant = halfLinear * halfLinear - (camera.position.lengthSq() - pointRadius * pointRadius)

  if (discriminant < 0) return

  const root = Math.sqrt(discriminant)
  const near = -halfLinear - root
  const far = -halfLinear + root

  if (far < 0) return

  const distance = near >= 0 && Math.abs(near - distanceLeft) <= Math.abs(far - distanceLeft) ? near : far

  camera.quaternion.premultiply(carry)
  zoomRay.set(camera.position, zoomAlong).at(distance, hit)
  turn.setFromUnitVectors(hit.normalize(), to.copy(point).normalize())
  turnAboutCenter(camera, turn)
  camera.updateMatrixWorld()
}

/**
 * A zoom-out step near the ground that keeps heading and pitch: the camera rises so its height above the point under
 * the pointer grows by `share` (at least a share of its distance to the point: a point as high as the camera would
 * otherwise hold it), then turns about the Earth's centre to bring that point back under the pointer. With no point
 * (the sky), a straight rise by the share of the height above the ellipsoid.
 */
export const riseAroundPoint = (camera: Camera, point: Vector3 | null, pointerDirection: Vector3, share: number): void => {
  WGS84_ELLIPSOID.getPositionToNormal(camera.position, up)
  if (point === null) {
    camera.position.addScaledVector(up, heightAboveEllipsoidMeters(camera.position) * share)
    camera.updateMatrixWorld()

    return
  }

  const pointRadius = point.length()
  const rise = Math.max(camera.position.length() - pointRadius, camera.position.distanceTo(point) * MINIMUM_RISE_SHARE_OF_DISTANCE)

  camera.position.addScaledVector(up, rise * share)
  // The pointer's ray from the raised camera (it did not turn) meets the sphere through the point: turned onto the
  // point. A ray close to the horizon can pass above that sphere once raised: the step is then a straight rise.
  ray.set(camera.position, pointerDirection)
  if (camera.position.length() > pointRadius && intersectNear(ray, pointRadius, hit)) {
    turn.setFromUnitVectors(hit.normalize(), from.copy(point).normalize())
    turnAboutCenter(camera, turn)
  }

  camera.updateMatrixWorld()
}

/**
 * A zoom step far from the ground: straight away from the Earth's centre by `share` of the height (negative: towards
 * it), up to `maximumDistanceMeters` from the centre. `towardsCenter` (0 to 1) turns the camera that share of the way
 * to look at the centre and to hold north up, so the shrinking globe stays in view.
 */
export const zoomOutFromCenter = (camera: Camera, share: number, maximumDistanceMeters: number, towardsCenter = 0): void => {
  if (towardsCenter > 0) {
    lookTowardsCenter(camera, towardsCenter)
    alignUpTowards(camera, to.set(0, 0, 1), towardsCenter / 2)
  }

  const distance = camera.position.length()
  const step = Math.min((distance - EARTH_RADIUS_METERS) * Math.max(share, -0.5), maximumDistanceMeters - distance)

  if (step !== 0 && (step > 0 || distance > EARTH_RADIUS_METERS)) camera.position.setLength(distance + step)

  camera.updateMatrixWorld()
}

/** Turns the camera `amount` (0 to 1) of the way from where it looks to the Earth's centre. */
const lookTowardsCenter = (camera: Camera, amount: number): void => {
  camera.updateMatrixWorld()
  forward.set(0, 0, -1).transformDirection(camera.matrixWorld)
  to.copy(camera.position)
    .negate()
    .normalize()
    .lerp(forward, 1 - amount)
    .normalize()
  turn.setFromUnitVectors(forward, to)
  camera.quaternion.premultiply(turn)
  camera.updateMatrixWorld()
}

/**
 * Rolls the camera about where it looks, `amount` (0 to 1) of the way to having `worldUp` at the top of the screen.
 * Nothing when it looks along `worldUp`.
 */
const alignUpTowards = (camera: Camera, worldUp: Vector3, amount: number): void => {
  camera.updateMatrixWorld()
  forward.set(0, 0, -1).transformDirection(camera.matrixWorld)
  cameraUp.set(0, 1, 0).transformDirection(camera.matrixWorld)
  from.copy(worldUp).projectOnPlane(forward)
  if (from.lengthSq() < 1e-6) return

  turn.setFromUnitVectors(cameraUp, from.normalize())
  if (amount < 1) turn.slerpQuaternions(identity, turn, amount)

  camera.quaternion.premultiply(turn)
  camera.updateMatrixWorld()
}

const identity = new Quaternion()

/**
 * Tilt of the camera at a point: the angle between where it looks and straight down the ground's normal there, in
 * radians (0 looks straight down, π/2 at the horizon).
 */
export const tiltAtRadians = (camera: Camera, groundUp: Vector3): number => {
  camera.updateMatrixWorld()
  forward.set(0, 0, -1).transformDirection(camera.matrixWorld)

  return Math.acos(MathUtils.clamp(-forward.dot(groundUp), -1, 1))
}

/** A turn about a point of the ground, for `rotateAroundPivot`. Keep one and change its fields in per-frame code. */
export interface PivotRotation {
  /** The point of the ground turned about. */
  pivot: Vector3
  /** The ground's normal at `pivot`. */
  groundUp: Vector3
  /** About `groundUp`: positive turns the view clockwise seen from above. */
  headingRadians: number
  /** About the camera's right: positive towards the horizon. */
  tiltRadians: number
  minimumTiltRadians: number
  maximumTiltRadians: number
}

/**
 * Turns the camera about a point of the ground: the heading about the ground's normal, then the tilt about the camera's
 * right, keeping the tilt between `minimumTiltRadians` and `maximumTiltRadians`. A tilt already outside them is not
 * pushed back, only kept from going farther. Returns the tilt applied, in radians.
 */
export const rotateAroundPivot = (camera: Camera, rotation: Readonly<PivotRotation>): number => {
  const { pivot, groundUp, headingRadians, tiltRadians, minimumTiltRadians, maximumTiltRadians } = rotation

  if (headingRadians !== 0) {
    turn.setFromAxisAngle(groundUp, -headingRadians)
    camera.position.sub(pivot).applyQuaternion(turn).add(pivot)
    camera.quaternion.premultiply(turn)
    camera.updateMatrixWorld()
  }

  if (tiltRadians === 0) return 0

  const tilt = tiltAtRadians(camera, groundUp)
  // Towards the horizon, the line from the camera to the pivot is held to the limit too: with the pivot above the
  // screen's centre it reaches the horizon before the view does, and the orbit would carry the camera underground.
  const step =
    tiltRadians > 0
      ? Math.max(Math.min(tiltRadians, maximumTiltRadians - Math.max(tilt, pivotRayTiltRadians(camera, pivot, groundUp))), 0)
      : Math.min(Math.max(tiltRadians, minimumTiltRadians - tilt), 0)

  if (step === 0) return 0

  cameraUp.set(1, 0, 0).transformDirection(camera.matrixWorld)
  turn.setFromAxisAngle(cameraUp, step)
  camera.position.sub(pivot).applyQuaternion(turn).add(pivot)
  camera.quaternion.premultiply(turn)
  camera.updateMatrixWorld()

  return step
}

/** The angle between the line from the camera to `pivot` and straight down `groundUp`, in radians. */
const pivotRayTiltRadians = (camera: Camera, pivot: Vector3, groundUp: Vector3): number => {
  to.copy(pivot).sub(camera.position)
  const length = to.length()

  if (length === 0) return 0

  return Math.acos(MathUtils.clamp(-to.dot(groundUp) / length, -1, 1))
}

/** Rolls the camera level with the ground under it (no roll), unless it looks nearly straight down or up. */
export const levelCamera = (camera: Camera): void => {
  WGS84_ELLIPSOID.getPositionToNormal(camera.position, up)
  camera.updateMatrixWorld()
  forward.set(0, 0, -1).transformDirection(camera.matrixWorld)
  if (Math.abs(forward.dot(up)) > 0.999) return

  alignUpTowards(camera, up, 1)
}

/** The camera's height above the ellipsoid, in metres (negative below it). */
const heightAboveEllipsoidMeters = (position: Vector3): number => {
  return WGS84_ELLIPSOID.getPositionElevation(position)
}

/**
 * Lifts the camera, keeping where it looks, so it stays `minimumHeightMeters` above the ground under it
 * (`groundHeightMeters` above the ellipsoid). Returns true when it moved.
 */
export const keepAboveGround = (camera: Camera, groundHeightMeters: number, minimumHeightMeters: number): boolean => {
  WGS84_ELLIPSOID.getPositionToCartographic(camera.position, cartographic)
  const lowest = groundHeightMeters + minimumHeightMeters

  if (cartographic.height >= lowest) return false

  WGS84_ELLIPSOID.getCartographicToPosition(cartographic.lat, cartographic.lon, lowest, camera.position)
  camera.updateMatrixWorld()

  return true
}

/**
 * Farthest the camera goes from the Earth's centre: where the globe spans half the camera's narrower field of view.
 */
export const maximumGlobeDistanceMeters = (camera: PerspectiveCamera): number => {
  return 2 * globeFillDistanceMeters(camera)
}

/** Distance from the Earth's centre at which the globe fills the camera's narrower field of view. */
export const globeFillDistanceMeters = (camera: PerspectiveCamera): number => {
  const halfVertical = MathUtils.degToRad(camera.fov) / 2
  const halfHorizontal = Math.atan(Math.tan(halfVertical) * camera.aspect)

  return Math.max(EARTH_RADIUS_METERS / Math.tan(halfVertical), EARTH_RADIUS_METERS / Math.tan(halfHorizontal))
}

/**
 * Near and far planes around the globe: near reaches a quarter radius in front of the globe (down to a metre at the
 * ground), far reaches the horizon.
 */
export const fitGlobeClippingPlanes = (camera: PerspectiveCamera): void => {
  const distance = camera.position.length()
  const margin = 0.25 * EARTH_RADIUS_METERS
  const nearest = MathUtils.lerp(1, 1000, MathUtils.clamp((distance - EARTH_RADIUS_METERS) / margin, 0, 1))
  const near = Math.max(nearest, distance - EARTH_RADIUS_METERS - margin)

  WGS84_ELLIPSOID.getPositionToCartographic(camera.position, cartographic)
  const elevation = Math.max(cartographic.height, MINIMUM_HORIZON_ELEVATION_METERS)
  const far = WGS84_ELLIPSOID.calculateHorizonDistance(cartographic.lat, elevation) + 0.1

  if (camera.near === near && camera.far === far) return

  camera.near = near
  camera.far = far
  camera.updateProjectionMatrix()
}
