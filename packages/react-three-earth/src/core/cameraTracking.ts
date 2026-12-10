import type { GroundedTuple } from './geographicTuple.js'
import type { FlyToOptions } from './cameraAnimation.js'

/**
 * What `earth.camera.follow` and `orbit` keep at the centre, read again every frame: a position tuple (mutate it
 * to move the target), anything with `geographicPosition` (an `Anchor` holding a model, or an `AnchorHtml`), or a function returning the position (null while there is none, and the
 * camera holds). Leave the height out, or give `'terrain'`, to follow the terrain under the target.
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * earth.camera.follow([138.73, 35.36], { zoom: 12 })
 * ```
 */
export type CameraTarget =
  | GroundedTuple
  | { readonly geographicPosition: GroundedTuple }
  | (() => GroundedTuple | null | undefined)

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

/**
 * Where a camera target is now, or null when it has no position.
 * @internal
 */
export const readCameraTarget = (target: CameraTarget): GroundedTuple | null => {
  if (typeof target === 'function') return target() ?? null
  if (!Array.isArray(target)) return (target as { readonly geographicPosition: GroundedTuple }).geographicPosition
  return target as GroundedTuple
}
