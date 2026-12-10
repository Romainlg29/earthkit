import { getEastNorthUpAxes } from '@earthkit/globe/nodes'
import { placeCameraAround } from '@earthkit/globe'
import { MathUtils, Vector3, type Camera } from 'three'

/** Where a camera looks, in its local frame: heading clockwise from north, pitch above the horizon (negative down). */
export interface HeadingPitch {
  headingRadians: number
  pitchRadians: number
}

const east = new Vector3()
const north = new Vector3()
const up = new Vector3()
const forward = new Vector3()
const cameraUp = new Vector3()

/** Steepest pitch up or down a look reaches, in radians: just short of straight up or down, where heading is lost. */
export const MAXIMUM_LOOK_PITCH_RADIANS = MathUtils.degToRad(89)

/**
 * The heading and pitch a camera looks at, in the local frame at its position, into `target`. Looking straight down
 * (or up), the heading is where the top of the screen points.
 */
export const readHeadingPitch = (camera: Camera, target: HeadingPitch = { headingRadians: 0, pitchRadians: 0 }): HeadingPitch => {
  camera.updateMatrixWorld()
  getEastNorthUpAxes(camera.position, east, north, up)
  forward.set(0, 0, -1).transformDirection(camera.matrixWorld)
  const vertical = MathUtils.clamp(forward.dot(up), -1, 1)
  target.pitchRadians = Math.asin(vertical)
  // Nearly straight down or up, where the view points along the screen's top instead.
  const along = Math.abs(vertical) > 0.999 ? cameraUp.set(0, 1, 0).transformDirection(camera.matrixWorld).multiplyScalar(-Math.sign(vertical)) : forward
  target.headingRadians = Math.atan2(along.dot(east), along.dot(north))
  return target
}

/**
 * Turns the camera, where it stands, to look at a heading and pitch in the local frame at its position, level (no
 * roll). Call it after moving the camera, so it stays level with the ground as it travels around the planet.
 */
export const orientCamera = (camera: Camera, headingRadians: number, pitchRadians: number): void => {
  getEastNorthUpAxes(camera.position, east, north, up)
  placeCameraAround(camera, forward.copy(camera.position), east, north, up, headingRadians, pitchRadians, 0)
}

/** The local east, north and up directions at the camera, into the three targets. */
export const localFrameAt = (position: Vector3, eastTarget: Vector3, northTarget: Vector3, upTarget: Vector3): void => {
  getEastNorthUpAxes(position, eastTarget, northTarget, upTarget)
}
