import { getEastNorthUpAxes } from '@earthkit/globe/nodes'
import { placeCameraAround, type CameraPlacement } from '@earthkit/globe'
import { MathUtils, Vector3, type Camera } from 'three'

/**
 * Where a camera looks, in its local frame: heading clockwise from north, pitch above the horizon (negative down).
 *
 * @example
 * ```ts
 * import { PerspectiveCamera } from 'three'
 * import { type HeadingPitch, orientCamera } from '@earthkit/controls'
 * const camera = new PerspectiveCamera()
 * const view: HeadingPitch = { headingRadians: Math.PI / 2, pitchRadians: -0.3 }
 * orientCamera(camera, view.headingRadians, view.pitchRadians)
 * ```
 */
export interface HeadingPitch {
  headingRadians: number
  pitchRadians: number
}

const east = new Vector3()
const north = new Vector3()
const up = new Vector3()
const forward = new Vector3()
const cameraUp = new Vector3()
const orientation: CameraPlacement = { target: forward, east, north, up, headingRadians: 0, pitchRadians: 0, distanceMeters: 0 }

/**
 * Steepest pitch up or down a look reaches, in radians: just short of straight up or down, where heading is lost.
 *
 * @example
 * ```ts
 * import { PerspectiveCamera } from 'three'
 * import { MAXIMUM_LOOK_PITCH_RADIANS, readHeadingPitch } from '@earthkit/controls'
 * const camera = new PerspectiveCamera()
 * const pitchRadians = Math.min(MAXIMUM_LOOK_PITCH_RADIANS, readHeadingPitch(camera).pitchRadians + 0.1)
 * ```
 */
export const MAXIMUM_LOOK_PITCH_RADIANS = MathUtils.degToRad(89)

/**
 * The heading and pitch a camera looks at, in the local frame at its position, into `target`. Looking straight down
 * (or up), the heading is where the top of the screen points.
 *
 * @example
 * ```ts
 * import { PerspectiveCamera } from 'three'
 * import { readHeadingPitch, orientCamera } from '@earthkit/controls'
 * const camera = new PerspectiveCamera()
 * const { headingRadians, pitchRadians } = readHeadingPitch(camera)
 * orientCamera(camera, headingRadians + 0.1, pitchRadians)
 * ```
 */
export const readHeadingPitch = (camera: Camera, target?: HeadingPitch): HeadingPitch => {
  const output: HeadingPitch = target ?? { headingRadians: 0, pitchRadians: 0 }

  camera.updateMatrixWorld()
  getEastNorthUpAxes(camera.position, east, north, up)
  forward.set(0, 0, -1).transformDirection(camera.matrixWorld)
  const vertical = MathUtils.clamp(forward.dot(up), -1, 1)

  output.pitchRadians = Math.asin(vertical)
  // Nearly straight down or up, where the view points along the screen's top instead.
  const along = Math.abs(vertical) > 0.999 ? cameraUp.set(0, 1, 0).transformDirection(camera.matrixWorld).multiplyScalar(-Math.sign(vertical)) : forward

  output.headingRadians = Math.atan2(along.dot(east), along.dot(north))

  return output
}

/**
 * Turns the camera, where it stands, to look at a heading and pitch in the local frame at its position, level (no
 * roll). Call it after moving the camera, so it stays level with the ground as it travels around the planet.
 *
 * @example
 * ```ts
 * import { PerspectiveCamera } from 'three'
 * import { orientCamera } from '@earthkit/controls'
 * const camera = new PerspectiveCamera()
 * // Looking east, a little down.
 * orientCamera(camera, Math.PI / 2, -0.2)
 * ```
 */
export const orientCamera = (camera: Camera, headingRadians: number, pitchRadians: number): void => {
  getEastNorthUpAxes(camera.position, east, north, up)
  forward.copy(camera.position)
  orientation.headingRadians = headingRadians
  orientation.pitchRadians = pitchRadians
  placeCameraAround(camera, orientation)
}

/**
 * The local east, north and up directions at the camera, into the three targets.
 *
 * @example
 * ```ts
 * import { PerspectiveCamera } from 'three'
 * import { Vector3 } from 'three'
 * import { localFrameAt } from '@earthkit/controls'
 * const camera = new PerspectiveCamera()
 * const east = new Vector3()
 * const north = new Vector3()
 * const up = new Vector3()
 * localFrameAt(camera.position, east, north, up)
 * ```
 */
export const localFrameAt = (position: Vector3, eastTarget: Vector3, northTarget: Vector3, upTarget: Vector3): void => {
  getEastNorthUpAxes(position, eastTarget, northTarget, upTarget)
}
