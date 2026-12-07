import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Vector2, Vector3, type Camera } from 'three'

import type { CameraController } from './CameraController.js'
import type { Earth } from './Earth.js'
import { EarthControls, isDragState, stopInertia } from './EarthControls.js'
import { applyTwoFingerTilt, applyTwoFingerTransformOnGlobe, getScreenRay, type TwoFingerFrame } from './TouchGestures.js'

const screenCenter = new Vector2(0, 0)
const gesturePivot = new Vector3()
const gestureUp = new Vector3()

/**
 * The default controller on the globe: orbit, pan and zoom to the pointer with the mouse and one finger, two-finger
 * gestures, near and far planes fitted to the globe, and a pivot marker while turning. Its tilt range narrows to the
 * camera's tilt limits (`earth.camera.setLimits`), so a turn stops at a limit around its own pivot.
 *
 * Built on 3DTilesRenderer's `GlobeControls` for now (`EarthControls`); the members here stay as that is replaced.
 */
export class GlobeController implements CameraController {
  onStart: (() => void) | null = null
  /** Steepest tilt away from looking straight down, in radians, for drags, two-finger tilts and the keyboard. Default: 80°. */
  maximumTiltRadians = MathUtils.degToRad(80)
  /** The controls underneath (3DTilesRenderer's, going away): not part of the public API. */
  protected readonly controls = new EarthControls()

  constructor(protected readonly earth: Earth) {
    this.controls.setScene(earth)
    this.controls.maxAltitude = this.maximumTiltRadians
    this.controls.addEventListener('start', () => this.onStart?.())
  }

  get enabled(): boolean {
    return this.controls.enabled
  }

  set enabled(value: boolean) {
    this.controls.enabled = value
  }

  get panning(): boolean {
    return isDragState(this.controls)
  }

  get doubleClickZoom(): boolean {
    return this.controls.enableDoubleTapZoom
  }

  set doubleClickZoom(value: boolean) {
    this.controls.enableDoubleTapZoom = value
  }

  get damping(): boolean {
    return this.controls.enableDamping
  }

  set damping(value: boolean) {
    this.controls.enableDamping = value
  }

  /** Lowest the camera goes above the ground, in metres. Default: 10. */
  get minimumHeightMeters(): number {
    return this.controls.minDistance
  }

  set minimumHeightMeters(value: number) {
    this.controls.minDistance = value
  }

  setCamera(camera: Camera): void {
    this.controls.setCamera(camera)
  }

  attach(domElement: HTMLElement): void {
    this.controls.attach(domElement)
  }

  detach(): void {
    this.controls.detach()
  }

  stopMotion(): void {
    stopInertia(this.controls)
  }

  update(deltaSeconds?: number): void {
    const controls = this.controls
    const tiles = this.earth.terrain?.tiles
    if (tiles !== undefined && controls.ellipsoidGroup !== tiles.group) controls.setEllipsoid(tiles.ellipsoid, tiles.group)
    this.fitTiltToLimits()
    controls.update(deltaSeconds)
  }

  /**
   * The tilt range (in radians from looking straight down): `maximumTiltRadians`, narrowed to the camera's tilt limits,
   * which win when the two do not overlap.
   */
  protected fitTiltToLimits(): void {
    const { minimumTiltDegrees, maximumTiltDegrees } = this.earth.camera.getLimits()
    const controls = this.controls
    controls.minAltitude = minimumTiltDegrees === undefined ? 0 : Math.max(0, MathUtils.degToRad(minimumTiltDegrees))
    controls.maxAltitude = maximumTiltDegrees === undefined ? this.maximumTiltRadians : Math.min(this.maximumTiltRadians, MathUtils.degToRad(maximumTiltDegrees))
    if (controls.maxAltitude < controls.minAltitude) controls.maxAltitude = controls.minAltitude
  }

  applyTwoFingerGesture(gesture: TwoFingerFrame): void {
    const camera = this.controls.camera
    if (camera === null) return
    stopInertia(this.controls)
    // GlobeControls caps zoom out at a distance from the Earth's centre that keeps the globe in view.
    const internals = this.controls as unknown as { _getMaxPerspectiveDistance?: () => number }
    const perspective = (camera as Camera & { isPerspectiveCamera?: boolean }).isPerspectiveCamera === true
    const maximumDistanceMeters = perspective ? (internals._getMaxPerspectiveDistance?.() ?? Infinity) : Infinity
    const minimumHeightMeters = this.controls.minDistance
    const maximumHeightMeters = Math.max(maximumDistanceMeters - WGS84_ELLIPSOID.radius.x, minimumHeightMeters)
    if (gesture.mode === 'transform') {
      applyTwoFingerTransformOnGlobe(camera, gesture, { minimumHeightMeters, maximumHeightMeters })
      return
    }
    if (WGS84_ELLIPSOID.intersectRay(getScreenRay(camera, screenCenter), gesturePivot) === null) return
    WGS84_ELLIPSOID.getPositionToNormal(gesturePivot, gestureUp)
    const tiltLimitDegrees = this.earth.camera.getLimits().maximumTiltDegrees ?? 90
    applyTwoFingerTilt(camera, gesture, gesturePivot, gestureUp, Math.min(this.maximumTiltRadians, MathUtils.degToRad(tiltLimitDegrees)))
  }

  dispose(): void {
    this.controls.dispose()
  }
}
