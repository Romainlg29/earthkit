import type { GeographicPosition } from './camera.js'
import type { FlyToOptions } from './cameraAnimation.js'

/**
 * What `earth.camera.follow` and `orbit` keep at the centre, read again every frame: a position object (mutate it
 * to move the target), anything with `getPosition()` (a `Marker`), anything with `geographicPosition` (a
 * `GeographicAnchor` holding a model), or a function returning the position (null while there is none, and the
 * camera holds). Leave `heightMeters` out to follow the terrain under the target.
 */
export type CameraTarget =
  | GeographicPosition
  | { getPosition(): GeographicPosition }
  | { readonly geographicPosition: GeographicPosition }
  | (() => GeographicPosition | null | undefined)

/**
 * `follow`'s options. The camera first flies to the target (`flyTo`, which these options steer); the view
 * fields set the view it arrives at, and default to the current one.
 */
export interface FollowOptions extends FlyToOptions {
  zoom?: number
  /** Distance from the camera to the target. `zoom` wins when both are given. */
  distanceMeters?: number
  headingDegrees?: number
  /** Angle below the horizon: -90 looks straight down. */
  pitchDegrees?: number
}

/** `orbit`'s options: `follow`'s, and the speed of the turn. */
export interface OrbitOptions extends FollowOptions {
  /**
   * How fast the camera circles the target, clockwise seen from above; negative turns the other way. It eases
   * in over the first second. Without `essential`, it does not turn for users who asked the system to reduce
   * motion. Default: 6 (a turn a minute).
   */
  degreesPerSecond?: number
}

/** `orbit`'s default speed: a turn a minute. */
export const DEFAULT_ORBIT_DEGREES_PER_SECOND = 6

/** Where a camera target is now, or null when it has no position. */
export const readCameraTarget = (target: CameraTarget): GeographicPosition | null => {
  if (typeof target === 'function') return target() ?? null
  if ('getPosition' in target && typeof target.getPosition === 'function') return target.getPosition()
  if ('geographicPosition' in target) return target.geographicPosition
  return target as GeographicPosition
}
