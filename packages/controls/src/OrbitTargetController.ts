import { placeCameraAround, toCartesian, type CameraController, type CameraPlacement, type Earth, type GeographicTuple } from '@earthkit/globe'
import { MathUtils, Vector3, type Camera } from 'three'

import { GAMEPAD_BUTTONS, GamepadInput } from './GamepadInput.js'
import { clampAboveTerrain } from './geodesy.js'
import { localFrameAt } from './orientation.js'
import { PointerLook } from './PointerLook.js'

const east = new Vector3()
const north = new Vector3()
const up = new Vector3()
const center = new Vector3()
const look = { xPixels: 0, yPixels: 0 }
const placement: CameraPlacement = { target: new Vector3(), east, north, up, headingRadians: 0, pitchRadians: 0, distanceMeters: 0 }

/** What `OrbitTargetController` orbits: a place, or a function read every frame (a moving object), null to hold. */
export type OrbitTarget = GeographicTuple | (() => GeographicTuple | null)

/**
 * Orbits a place or a moving object, for showcases and games: the camera stays `distanceMeters` from the target, at
 * `headingRadians` and `pitchRadians`, and follows it as it moves. A drag turns around it, the wheel moves closer or
 * farther, and `autoRotateRadiansPerSecond` turns on its own. The camera stays above the terrain.
 *
 * @example
 * ```ts
 * import { OrbitTargetController } from '@earthkit/controls'
 * import { EarthViewControls } from '@earthkit/globe'
 * const boat = { longitude: 6.8, latitude: 45.8 }
 * const orbit = new OrbitTargetController(earth, { target: () => [boat.longitude, boat.latitude, 0] })
 * const controls = new EarthViewControls(earth, { globe: orbit })
 * ```
 */
export class OrbitTargetController implements CameraController {
  onStart: (() => void) | null = null
  /** What the camera orbits; null holds the camera where it is. */
  target: OrbitTarget | null
  /** Closest and farthest the wheel goes, in metres. Defaults: 20 and 20 000 000. */
  minimumDistanceMeters = 20
  maximumDistanceMeters = 20_000_000
  /** Compass direction the camera faces, clockwise from north, in radians. Default: 0. */
  headingRadians: number
  /** Angle below the horizon, negative looks down, in radians, held between -89° and -1°. Default: -30°. */
  pitchRadians: number
  /** Turns around the target on its own, in radians per second (positive clockwise from above). Default: 0. */
  autoRotateRadiansPerSecond = 0
  /** How far a pixel of drag turns, in radians. Default: 0.005. */
  lookRadiansPerPixel = 0.005
  /** How fast the camera catches up with a moving target and a wheel step, per second; Infinity for at once. Default: 8. */
  followPerSecond = 8
  /** Lowest the camera goes above the ground, in metres. Default: 2. */
  minimumHeightMeters = 2
  /** The pointer's drag. */
  readonly look = new PointerLook()
  /** The gamepad: its right stick turns around the target, its right trigger moves closer and its left one farther. */
  readonly gamepad = new GamepadInput()
  /** How fast the gamepad's right stick turns at full push, in radians per second. Default: 2. */
  gamepadLookRadiansPerSecond = 2
  protected enabledValue = true
  protected camera: Camera | null = null
  protected element: HTMLElement | null = null
  protected distanceMetersValue: number
  /** The distance the wheel asked for, which `distanceMeters` eases to. */
  protected targetDistanceMeters: number
  /** The point orbited as the camera sees it, easing to the target. */
  protected readonly followed = new Vector3()
  protected hasFollowed = false

  constructor(
    protected readonly earth: Earth,
    {
      target = null,
      distanceMeters = 500,
      headingDegrees = 0,
      pitchDegrees = -30,
    }: { target?: OrbitTarget | null; distanceMeters?: number; headingDegrees?: number; pitchDegrees?: number } = {},
  ) {
    this.target = target
    this.distanceMetersValue = distanceMeters
    this.targetDistanceMeters = distanceMeters
    this.headingRadians = MathUtils.degToRad(headingDegrees)
    this.pitchRadians = MathUtils.degToRad(pitchDegrees)
    this.look.onStart = this.gamepad.onStart = () => {
      if (this.enabledValue) this.onStart?.()
    }
  }

  /** Distance from the target, in metres; setting it moves the camera there on the next update. Default: 500. */
  get distanceMeters(): number {
    return this.distanceMetersValue
  }

  set distanceMeters(value: number) {
    this.distanceMetersValue = value
    this.targetDistanceMeters = value
  }

  get enabled(): boolean {
    return this.enabledValue
  }

  set enabled(value: boolean) {
    if (value === this.enabledValue) return

    this.enabledValue = value
    this.look.enabled = value
    if (!value) this.gamepad.release()
  }

  setCamera(camera: Camera): void {
    this.camera = camera
  }

  attach(domElement: HTMLElement): void {
    if (this.element !== null) this.detach()

    this.element = domElement
    this.look.attach(domElement)
    this.gamepad.attach()
    domElement.addEventListener('wheel', this.handleWheel, { passive: false })
  }

  detach(): void {
    this.look.detach()
    this.gamepad.detach()
    this.element?.removeEventListener('wheel', this.handleWheel)
    this.element = null
  }

  /** Moves to the target at once, without easing (after setting a new `target` far away, for example). */
  jumpToTarget(): void {
    this.hasFollowed = false
    this.distanceMetersValue = this.targetDistanceMeters
  }

  update(deltaSeconds = 1 / 60): void {
    const camera = this.camera

    if (!this.enabledValue || camera === null || this.target === null) return

    const position = typeof this.target === 'function' ? this.target() : this.target

    if (position === null) {
      this.look.take(look)

      return
    }

    const seconds = Math.min(deltaSeconds, 0.1)

    this.look.take(look)
    this.applyGamepad(seconds)
    this.headingRadians += look.xPixels * this.lookRadiansPerPixel + this.autoRotateRadiansPerSecond * seconds
    this.pitchRadians = MathUtils.clamp(this.pitchRadians + look.yPixels * this.lookRadiansPerPixel, MathUtils.degToRad(-89), MathUtils.degToRad(-1))
    const ease = this.followPerSecond === Infinity ? 1 : 1 - Math.exp(-this.followPerSecond * seconds)

    toCartesian(position, center)
    // A target far away is jumped to: easing there would pass through the Earth.
    if (this.hasFollowed && this.followed.distanceToSquared(center) < (20 * this.distanceMeters) ** 2) this.followed.lerp(center, ease)
    else this.followed.copy(center)

    this.hasFollowed = true
    this.distanceMetersValue += (this.targetDistanceMeters - this.distanceMeters) * ease
    localFrameAt(this.followed, east, north, up)
    placement.target = this.followed
    placement.headingRadians = this.headingRadians
    placement.pitchRadians = this.pitchRadians
    placement.distanceMeters = this.distanceMeters
    placeCameraAround(camera, placement)
    clampAboveTerrain(this.earth, camera, this.minimumHeightMeters)
  }

  dispose(): void {
    this.detach()
  }

  /** Turns with the right stick and moves closer or farther with the triggers. */
  protected applyGamepad(seconds: number): void {
    const { gamepad } = this

    gamepad.poll()
    this.headingRadians += gamepad.rightStick.x * this.gamepadLookRadiansPerSecond * seconds
    // Clamped with the drag's
    this.pitchRadians -= gamepad.rightStick.y * this.gamepadLookRadiansPerSecond * seconds
    // Full push: three times closer or farther each second.
    const farther = gamepad.pressure(GAMEPAD_BUTTONS.leftTrigger) - gamepad.pressure(GAMEPAD_BUTTONS.rightTrigger)

    if (farther !== 0) this.setTargetDistance(this.targetDistanceMeters * 3 ** (farther * seconds))
  }

  protected setTargetDistance(distanceMeters: number): void {
    this.targetDistanceMeters = MathUtils.clamp(distanceMeters, this.minimumDistanceMeters, this.maximumDistanceMeters)
  }

  protected readonly handleWheel = (event: WheelEvent): void => {
    if (!this.enabledValue) return

    event.preventDefault()
    const pixels = event.deltaMode === 2 ? event.deltaY * 800 : event.deltaMode === 1 ? event.deltaY * 40 : event.deltaY

    // A notch (100 pixels) is 12 % closer or farther.
    this.setTargetDistance(this.targetDistanceMeters * Math.exp(pixels * 0.0012))
    this.onStart?.()
  }
}
