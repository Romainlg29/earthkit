import type { Earth } from '@earthkit/globe'
import { Vector3, type Camera } from 'three'

import { GAMEPAD_BUTTONS } from './GamepadInput.js'
import { clampAboveTerrain, geodeticFromCartesian, type Geodetic } from './geodesy.js'
import { LookController } from './LookController.js'
import { localFrameAt } from './orientation.js'

const east = new Vector3()
const north = new Vector3()
const up = new Vector3()
const forward = new Vector3()
const right = new Vector3()
const target = new Vector3()
const here: Geodetic = { longitudeRadians: 0, latitudeRadians: 0, heightMeters: 0 }

/**
 * Free flight, like a drone: `W` `S` fly where the camera looks, `A` `D` sideways, `E` or `Space` up and `Q` or `C`
 * down, `Shift` faster; the mouse looks. On a gamepad, the left stick flies, the right one looks, the right trigger climbs, the
 * left one descends and the right bumper goes faster. The speed grows with the height above the ground, so the same keys cross a
 * street low down and a country from orbit. It speeds up and slows down smoothly, and stays above the terrain.
 *
 * @example
 * ```ts
 * import { EarthViewControls } from '@earthkit/globe'
 * import { FlyController } from '@earthkit/controls'
 * const controls = new EarthViewControls(earth, { globe: new FlyController(earth) })
 * controls.keyboard.enabled = false // its arrows would stop the flight's momentum
 * ```
 */
export class FlyController extends LookController {
  /** Speed per metre of height above the ground, per second: at 100 m up, 0.5 flies at 50 m/s. Default: 0.5. */
  speedPerHeightPerSecond = 0.5
  /** Slowest speed, near the ground, in metres per second. Default: 2. */
  minimumSpeedMetersPerSecond = 2
  /** How much faster `Shift` goes. Default: 4. */
  boostMultiplier = 4
  /** How fast the speed reaches the keys' speed, per second: higher stops and starts sharper. Default: 6. */
  accelerationPerSecond = 6
  /** Lowest the camera goes above the ground, in metres. Default: 2. */
  minimumHeightMeters = 2
  /** The camera's velocity, in metres per second. */
  readonly velocity = new Vector3()

  constructor(earth: Earth) {
    super(earth)
    this.keys.preventDefaultKeys.add('Space')
  }

  override stopMotion(): void {
    this.velocity.set(0, 0, 0)
  }

  /** Up (1) or down (-1), from the keys and the triggers. */
  protected climb(): number {
    const { keys, gamepad } = this
    const rise = keys.isHeld('KeyE') || keys.isHeld('Space') ? 1 : gamepad.pressure(GAMEPAD_BUTTONS.rightTrigger)
    const descent = keys.isHeld('KeyQ') || keys.isHeld('KeyC') ? 1 : gamepad.pressure(GAMEPAD_BUTTONS.leftTrigger)

    return rise - descent
  }

  protected move(camera: Camera, deltaSeconds: number): void {
    const { keys, gamepad } = this

    localFrameAt(camera.position, east, north, up)
    const { headingRadians, pitchRadians } = this.view
    const horizontal = Math.cos(pitchRadians)

    forward
      .copy(north)
      .multiplyScalar(Math.cos(headingRadians) * horizontal)
      .addScaledVector(east, Math.sin(headingRadians) * horizontal)
      .addScaledVector(up, Math.sin(pitchRadians))
    right.copy(east).multiplyScalar(Math.cos(headingRadians)).addScaledVector(north, -Math.sin(headingRadians))
    geodeticFromCartesian(camera.position, here)
    const ground = this.earth.terrain?.sampleElevation(here.longitudeRadians, here.latitudeRadians) ?? 0
    const heightAboveGround = Math.max(here.heightMeters - ground, 0)
    const boosted = keys.isHeld('ShiftLeft') || keys.isHeld('ShiftRight') || gamepad.isPressed(GAMEPAD_BUTTONS.rightBumper)
    const boost = boosted ? this.boostMultiplier : 1
    const speed = Math.max(this.minimumSpeedMetersPerSecond, heightAboveGround * this.speedPerHeightPerSecond) * boost

    const forwardAxis = keys.axis('KeyW', 'KeyS') - gamepad.leftStick.y
    const sideAxis = keys.axis('KeyD', 'KeyA') + gamepad.leftStick.x
    const upAxis = this.climb()

    target.copy(forward).multiplyScalar(forwardAxis).addScaledVector(right, sideAxis).addScaledVector(up, upAxis)
    // A stick pushed part way flies slower; several keys at once fly no faster than one.
    if (target.lengthSq() > 0) target.setLength(speed * Math.min(Math.hypot(forwardAxis, sideAxis, upAxis), 1))

    this.velocity.lerp(target, 1 - Math.exp(-this.accelerationPerSecond * deltaSeconds))
    // Too slow to see: at rest, so a still camera reads still.
    if (this.velocity.lengthSq() < 1e-6) this.velocity.set(0, 0, 0)

    camera.position.addScaledVector(this.velocity, deltaSeconds)
    camera.updateMatrixWorld()
    clampAboveTerrain(this.earth, camera, this.minimumHeightMeters)
  }
}
