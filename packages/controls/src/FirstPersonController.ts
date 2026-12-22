import { Vector3, type Camera } from 'three'

import { GAMEPAD_BUTTONS } from './GamepadInput.js'
import { geodeticFromCartesian, type Geodetic } from './geodesy.js'
import { LookController } from './LookController.js'
import { localFrameAt } from './orientation.js'

const east = new Vector3()
const north = new Vector3()
const up = new Vector3()
const ahead = new Vector3()
const right = new Vector3()
const here: Geodetic = { longitudeRadians: 0, latitudeRadians: 0, heightMeters: 0 }

/**
 * Walking on the terrain, as in a first-person game: `W` `A` `S` `D` walk and strafe (`Shift` runs), the mouse looks
 * (a drag, or every move with `pointerLock`). On a gamepad, the left stick walks, the right one looks and the right bumper
 * or a press on the left stick runs. The eyes stay `eyeHeightMeters` above the ground under them. From
 * high up, the camera comes down to the ground in about a third of a second (`heightFollowPerSecond`).
 *
 * @example
 * ```ts
 * import { EarthViewControls } from '@earthkit/globe'
 * import { FirstPersonController } from '@earthkit/controls'
 * const controls = new EarthViewControls(earth, { globe: new FirstPersonController(earth) })
 * controls.keyboard.enabled = false // its arrows would turn the view against the walk
 * ```
 */
export class FirstPersonController extends LookController {
  /** Height of the eyes above the ground, in metres. Default: 1.7. */
  eyeHeightMeters = 1.7
  /** Walking speed, in metres per second. Default: 5. */
  walkSpeedMetersPerSecond = 5
  /** How much faster `Shift` goes. Default: 4. */
  runMultiplier = 4
  /** How fast the eyes reach their height above new ground (a step, a slope, a fall from the sky), per second. Default: 10. */
  heightFollowPerSecond = 10

  /** Whether `Shift`, the right bumper or a press on the left stick asks to run. */
  protected get running(): boolean {
    const { keys, gamepad } = this

    return (
      keys.isHeld('ShiftLeft') || keys.isHeld('ShiftRight') || gamepad.isPressed(GAMEPAD_BUTTONS.rightBumper) || gamepad.isPressed(GAMEPAD_BUTTONS.leftStick)
    )
  }

  protected move(camera: Camera, deltaSeconds: number): void {
    const { keys, gamepad } = this
    const forwardAxis = keys.axis('KeyW', 'KeyS') - gamepad.leftStick.y
    const sideAxis = keys.axis('KeyD', 'KeyA') + gamepad.leftStick.x

    localFrameAt(camera.position, east, north, up)
    if (forwardAxis !== 0 || sideAxis !== 0) {
      const heading = this.view.headingRadians

      // Along the ground, whatever the pitch.
      ahead.copy(north).multiplyScalar(Math.cos(heading)).addScaledVector(east, Math.sin(heading))
      right.copy(east).multiplyScalar(Math.cos(heading)).addScaledVector(north, -Math.sin(heading))
      const run = this.running ? this.runMultiplier : 1
      // A stick pushed part way walks slower; two keys at once walk no faster than one.
      const step = (this.walkSpeedMetersPerSecond * run * deltaSeconds) / Math.max(Math.hypot(forwardAxis, sideAxis), 1)

      camera.position.addScaledVector(ahead, forwardAxis * step).addScaledVector(right, sideAxis * step)
    }

    geodeticFromCartesian(camera.position, here)
    const ground = this.earth.terrain?.sampleElevation(here.longitudeRadians, here.latitudeRadians) ?? null

    // No tile under the camera yet: stay at the height it has.
    if (ground === null) return

    const target = ground + this.eyeHeightMeters
    // Never below the eyes' height, at once; down to it, smoothly.
    const share = here.heightMeters < target ? 1 : 1 - Math.exp(-this.heightFollowPerSecond * deltaSeconds)

    localFrameAt(camera.position, east, north, up)
    camera.position.addScaledVector(up, (target - here.heightMeters) * share)
  }
}
