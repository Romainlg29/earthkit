import type { CameraController, Earth } from '@earthkit/globe'
import type { Camera } from 'three'

import { GamepadInput } from './GamepadInput.js'
import { KeyState } from './KeyState.js'
import { MAXIMUM_LOOK_PITCH_RADIANS, orientCamera, readHeadingPitch, type HeadingPitch } from './orientation.js'
import { PointerLook } from './PointerLook.js'

const look = { xPixels: 0, yPixels: 0 }

/**
 * The base of the controllers that look with the pointer and move with held keys, on the globe: a drag (or, with
 * `pointerLock`, the locked mouse) turns the view, level with the ground, and a subclass moves the camera in `move`
 * from the keys held (`keys`) and the `gamepad`. Write a controller of your own on it by implementing `move`.
 *
 * Each frame it reads where the camera looks, so a camera animation or another controller in between is picked up,
 * adds the look, calls `move`, then levels the camera where it now stands.
 *
 * @example
 * ```ts
 * import { PerspectiveCamera } from 'three'
 * import { LookController } from '@earthkit/controls'
 * import { Camera } from 'three'
 * const camera = new PerspectiveCamera()
 * class SlideController extends LookController {
 *   speedMetersPerSecond = 3
 *   protected move(camera: Camera, deltaSeconds: number): void {
 *     const direction = this.keys.axis('KeyD', 'KeyA')
 *     camera.position.x += direction * this.speedMetersPerSecond * deltaSeconds
 *   }
 * }
 * ```
 */
export abstract class LookController implements CameraController {
  onStart: (() => void) | null = null
  /** The keys held on the map. */
  readonly keys = new KeyState()
  /** The pointer's look. */
  readonly look = new PointerLook()
  /** The gamepad: its right stick looks, and a subclass moves with the rest. `gamepad.enabled = false` turns it off. */
  readonly gamepad = new GamepadInput()
  /** How fast the gamepad's right stick turns the view at full push, in radians per second. Default: 2.5. */
  gamepadLookRadiansPerSecond = 2.5
  /** How far a pixel of pointer travel turns the view, in radians. Default: 0.004. */
  lookRadiansPerPixel = 0.004
  protected enabledValue = true
  protected camera: Camera | null = null
  protected element: HTMLElement | null = null
  /** Where the camera looks this frame, after the pointer's look. */
  protected readonly view: HeadingPitch = { headingRadians: 0, pitchRadians: 0 }

  constructor(protected readonly earth: Earth) {
    const start = () => {
      if (this.enabledValue) this.onStart?.()
    }

    this.keys.onKeyDown = start
    this.look.onStart = start
    this.gamepad.onStart = start
  }

  /** Moves the camera for this frame from the keys held, in its local frame; `view` is where it looks. */
  protected abstract move(camera: Camera, deltaSeconds: number): void

  /** True while it may move the camera (`EarthViewControls` sets it). Turned off, every key and look is let go, and the pointer ignored. */
  get enabled(): boolean {
    return this.enabledValue
  }

  set enabled(value: boolean) {
    if (value === this.enabledValue) return

    this.enabledValue = value
    this.look.enabled = value
    if (!value) {
      this.keys.release()
      this.gamepad.release()
      this.stopMotion()
    }
  }

  /** Lock the pointer on a click, so the mouse looks without a drag (`look.pointerLock`). Default: false. */
  get pointerLock(): boolean {
    return this.look.pointerLock
  }

  set pointerLock(value: boolean) {
    this.look.pointerLock = value
  }

  setCamera(camera: Camera): void {
    this.camera = camera
  }

  attach(domElement: HTMLElement): void {
    if (this.element !== null) this.detach()

    this.element = domElement
    this.keys.attach(domElement)
    this.look.attach(domElement)
    this.gamepad.attach()
  }

  detach(): void {
    this.keys.detach()
    this.look.detach()
    this.gamepad.detach()
    this.element = null
  }

  /** Drops momentum (a subclass's velocity); the keys held stay held. `EarthViewControls` calls it when other input begins. */
  stopMotion(): void {}

  update(deltaSeconds = 1 / 60): void {
    const camera = this.camera

    if (!this.enabledValue || camera === null) return

    const seconds = Math.min(deltaSeconds, 0.1)

    // First: an input that begins now stops a camera animation before the camera is read.
    this.gamepad.poll()
    readHeadingPitch(camera, this.view)
    this.look.take(look)
    const { rightStick } = this.gamepad
    // Squared, so a light push aims finely.
    const stickRadians = this.gamepadLookRadiansPerSecond * Math.hypot(rightStick.x, rightStick.y) * seconds

    this.view.headingRadians += look.xPixels * this.lookRadiansPerPixel + rightStick.x * stickRadians
    this.view.pitchRadians = Math.min(
      Math.max(this.view.pitchRadians - look.yPixels * this.lookRadiansPerPixel - rightStick.y * stickRadians, -MAXIMUM_LOOK_PITCH_RADIANS),
      MAXIMUM_LOOK_PITCH_RADIANS,
    )
    this.move(camera, seconds)
    orientCamera(camera, this.view.headingRadians, this.view.pitchRadians)
  }

  dispose(): void {
    this.detach()
  }
}
