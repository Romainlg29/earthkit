import {
  MathUtils,
  Raycaster,
  Vector2,
  Vector3,
  type Camera,
  type Intersection,
  type Material,
  type Mesh,
  type Object3D,
  type PerspectiveCamera,
  type Ray,
} from 'three'

import type { CameraController } from './CameraController.js'
import type { Earth } from './Earth.js'
import { dampingRetention, rotateAroundPivot } from './globe/globeMotion.js'
import { createPivotMarker } from './globe/pivotMarker.js'
import { getScreenRay, type TwoFingerFrame } from './TouchGestures.js'

/**
 * A wheel notch (100 pixels) zooms in by 6.25 % of the distance; pixels compound, so a frame's sum is a frame rate's.
 * @internal
 */
export const WHEEL_SCALE_PER_PIXEL = Math.log(1 - 0.0625) / 100
/** A double click or a double tap halves the distance to the point, over this long. */
const DOUBLE_CLICK_ZOOM_SECONDS = 0.25
/** Two presses this close in time and place are a double click or a double tap. */
const DOUBLE_CLICK_MILLISECONDS = 300
const DOUBLE_CLICK_PIXELS = 30
/** A press that moves less than this is a tap or a click. */
const TAP_TOLERANCE_PIXELS = 3
/**
 * A press held still this long, in frames' time, and over at least `FLING_MINIMUM_PAUSE_FRAMES` frames, stops: its
 * release is not a fling. The frames count for slow ones, where a single frame can outlast a pause between two moves.
 */
const FLING_MAXIMUM_PAUSE_SECONDS = 0.08
const FLING_MINIMUM_PAUSE_FRAMES = 2
/** A fling ends once its speed falls below this share of its speed at the release. */
const FLING_STOP_SHARE = 0.02
/** How much of the speed measured over a sixtieth of a second goes into the drag's velocity; the rest is the time before. */
const VELOCITY_SMOOTHING = 0.6
/** After a pause, this many frames with travel before a release flings: a twitch is not a fling. */
const FLING_MINIMUM_MOVING_FRAMES = 2

const screenPoint = new Vector2()
const raycaster = new Raycaster()
const intersections: Intersection[] = []

/** A press of the pointer on the map, from `pointerdown` to its lift. */
export interface PointerPress {
  /** `pan` drags the map; `rotate` (the right button, or Ctrl or Shift with the left) turns and tilts about the pivot. */
  mode: 'pan' | 'rotate'
  pointerId: number
  startX: number
  startY: number
  /**
   * Pan: the point grabbed at the press (`grabPoint`), which a drag keeps under the pointer. Rotate: the point turned
   * about, under the pointer at the press (`pointUnder`).
   */
  point: Vector3
  /** The ground's normal at `point` (`groundUpAt`). */
  groundUp: Vector3
  /** Rotate: the pointer's travel since the last frame, in client pixels. */
  pendingXPixels: number
  pendingYPixels: number
  /** The mouse button held for the press, as a bit of `PointerEvent.buttons` (1 left, 2 right); 0 for touch and pen. */
  buttonBit: number
}

interface DoubleClickZoom {
  point: Vector3
  /** Distance from the camera to the point when the zoom began, in metres. */
  startDistanceMeters: number
  elapsedSeconds: number
}

/**
 * The pointer input of a map camera controller, for any surface: a mouse or one-finger drag pans (the point grabbed
 * stays under the pointer), the right button (or Ctrl or Shift with the left) turns the view about the point under the pointer,
 * marked by a ring (across turns the heading, up and down tilts, within `maximumTiltRadians` and the camera's tilt
 * limits), the wheel zooms to the pointer, and a double click or a double tap zooms in on that point. With `damping`, a
 * drag or a turn let go while moving goes on, slowing down by `dampingFactor`.
 *
 * A subclass says what the surface is: where the pointer meets it (`pointUnder`, `grabPoint`, `groundUpAt`), how a drag
 * moves the camera and flings on (`drag`, `stepPanFling`), how the wheel zooms (`zoom`), and what holds after each frame
 * (`settle`: the ground, the clipping planes). `GlobeController` and `FlatMapController` are the two. What the
 * hooks may count on:
 *
 * - `beginFrame` runs before each frame's input and before a press picks its point, so it must not mind running twice
 *   in a frame. `applyTwoFingerGesture` comes before `update`: call `beginFrame` there too when the gesture needs it.
 * - `drag`, `stepPanFling` and `zoom` leave the camera's world matrix up to date (`camera.updateMatrixWorld()`). The last
 *   `drag` of a release runs outside a frame: the next frame's `settle` catches it up.
 * - A turn (and its fling) goes about the pivot's `groundUpAt` with `rotateAroundPivot`, so a surface needs a local up.
 * - A double click moves the camera straight towards the point, down to `minimumHeightMeters` from it.
 *
 * @example
 * ```ts
 * import { GlobeController, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 * declare const canvas: HTMLCanvasElement
 *
 * // `GlobeController` and `FlatMapController` extend it; subclass it for a surface of your own
 * const controller = new GlobeController(earth)
 * controller.attach(canvas)
 * controller.update(1 / 60)
 * controller.stopMotion()
 * ```
 */
export abstract class PointerCameraController implements CameraController {
  onStart: (() => void) | null = null
  doubleClickZoom = true
  damping = true
  /** Steepest tilt away from looking straight down, in radians, for the mouse, keyboard and two-finger tilts. */
  abstract maximumTiltRadians: number
  /** Lowest the camera goes above the ground, in metres. Default: 10. */
  minimumHeightMeters = 10
  /**
   * With `damping`, the share of a fling's speed lost every sixtieth of a second after a drag or a turn is let go
   * moving; 0 (or less) flings nothing. Default: 0.15.
   */
  dampingFactor = 0.15
  /**
   * The app's own objects (models, meshes it placed, its own 3D tiles) a press grabs, turns about and zooms to, ahead of
   * the ground: raycast once per press, wheel step or double click, never per frame. The camera is kept above the
   * terrain, not above these. Default: none (the terrain and the ellipsoid only).
   */
  pickableObjects: Object3D[] = []

  protected enabledValue = true
  protected camera: Camera | null = null
  protected element: HTMLElement | null = null
  protected savedTouchAction = ''
  protected press: PointerPress | null = null
  /** The pointer's latest position, in client pixels; null until the pointer first moves over the map. */
  protected pointer: { xPixels: number; yPixels: number } | null = null
  protected pointerMoved = false
  protected wheelPixels = 0
  protected lastTap: { timeMilliseconds: number; xPixels: number; yPixels: number } | null = null
  protected doubleClick: DoubleClickZoom | null = null
  /** The ring at the pivot while the mouse turns the view; made on the first turn. */
  protected pivotMarker: Mesh | null = null
  /** The tilt range `updateTiltRange` last worked out, in radians from looking straight down. */
  protected minimumTiltRadians = 0
  protected rangeMaximumTiltRadians = 0
  /**
   * Frames' time since the press last travelled (so a slow frame between two moves is not a pause): the time a move's
   * travel took, and how long the press has been held still.
   */
  protected stillSeconds = 0
  /** Frames since the press last travelled. */
  protected stillFrames = 0
  /** Frames with travel since the press began or last paused. */
  protected movingFrames = 0
  /** Where the press last travelled to, in client pixels. */
  protected appliedXPixels = 0
  protected appliedYPixels = 0
  /** A drag's velocity, in the subclass's terms (`drag` measures it, `stepPanFling` spends it), smoothed over frames. */
  protected panVelocity = new Vector3()
  /** A turn's heading and tilt speeds, in radians per second, smoothed over frames. */
  protected spinHeadingRadiansPerSecond = 0
  protected spinTiltRadiansPerSecond = 0
  /** The motion that goes on after a release, slowing down: none, the drag going on, or the view turning about `spinPivot`. */
  protected fling: 'none' | 'pan' | 'spin' = 'none'
  protected flingStopSpeed = 0
  protected spinPivot = new Vector3()
  protected spinGroundUp = new Vector3()

  constructor(protected readonly earth: Earth) {}

  /** The point under the pointer (client pixels) the view turns about and zooms to, into `target`; null on the sky. */
  protected abstract pointUnder(clientX: number, clientY: number, target: Vector3): Vector3 | null
  /** The point a press grabs to pan, into `target`; null when nothing can be grabbed there. */
  protected abstract grabPoint(clientX: number, clientY: number, target: Vector3): Vector3 | null
  /** The ground's normal at `point`, into `target`: the axis the heading turns about. */
  protected abstract groundUpAt(point: Vector3, target: Vector3): Vector3
  /**
   * Moves the camera so `point` is back under the pointer's `ray`. With `travelSeconds` (the time the travel took), it
   * also blends the drag's velocity into `panVelocity` by `smoothing`; 0 when it is the last move of a release.
   */
  protected abstract drag(camera: PerspectiveCamera, point: Vector3, ray: Ray, travelSeconds: number, smoothing: number): void
  /** One frame of a drag's fling at `panVelocity`, for `deltaSeconds`. */
  protected abstract stepPanFling(camera: PerspectiveCamera, deltaSeconds: number): void
  /** One zoom step to the pointer, for a wheel's `pixels` (negative in, positive out). */
  protected abstract zoom(camera: PerspectiveCamera, pixels: number): void
  /**
   * After each frame's input, whatever must hold: the ground under the camera, its level, the clipping planes. `moved`
   * is true when a pan, a zoom or a double click moved the camera this frame (a turn is already level).
   */
  protected abstract settle(camera: PerspectiveCamera, moved: boolean): void
  abstract applyTwoFingerGesture(gesture: TwoFingerFrame): void

  /** Before each frame's input: a subclass takes the surface for this frame (the flat map's plane follows its anchor). */
  protected beginFrame(_camera: PerspectiveCamera): void {}

  /**
   * True while the controller may move the camera (`EarthViewControls` sets it). Turned off, the press, the fling and
   * any zoom in progress end, so nothing carries over to when it is turned on again.
   */
  get enabled(): boolean {
    return this.enabledValue
  }

  set enabled(value: boolean) {
    if (value === this.enabledValue) return

    this.enabledValue = value
    if (value) return

    this.endPress()
    this.stopMotion()
    this.resetVelocity()
  }

  get panning(): boolean {
    return this.press?.mode === 'pan'
  }

  setCamera(camera: Camera): void {
    this.camera = camera
  }

  attach(domElement: HTMLElement): void {
    if (this.element !== null) this.detach()

    this.element = domElement
    this.savedTouchAction = domElement.style.touchAction
    domElement.style.touchAction = 'none'
    domElement.addEventListener('pointerdown', this.handlePointerDown)
    domElement.addEventListener('wheel', this.handleWheel, { passive: false })
    domElement.addEventListener('contextmenu', this.handleContextMenu)
    // On the window, so a drag that leaves the element goes on.
    window.addEventListener('pointermove', this.handlePointerMove)
    window.addEventListener('pointerup', this.handlePointerUp)
    window.addEventListener('pointercancel', this.handlePointerUp)
  }

  detach(): void {
    const element = this.element

    if (element === null) return

    element.style.touchAction = this.savedTouchAction
    element.removeEventListener('pointerdown', this.handlePointerDown)
    element.removeEventListener('wheel', this.handleWheel)
    element.removeEventListener('contextmenu', this.handleContextMenu)
    window.removeEventListener('pointermove', this.handlePointerMove)
    window.removeEventListener('pointerup', this.handlePointerUp)
    window.removeEventListener('pointercancel', this.handlePointerUp)
    this.element = null
    this.stopMotion()
    this.endPress()
    this.lastTap = null
  }

  stopMotion(): void {
    this.wheelPixels = 0
    this.doubleClick = null
    this.fling = 'none'
  }

  protected readonly handlePointerDown = (event: PointerEvent): void => {
    const camera = this.camera as PerspectiveCamera | null

    if (!this.enabled || !event.isPrimary || camera === null || !camera.isPerspectiveCamera) return

    if (this.press !== null) {
      // A press whose lift never came (the same pointer, or the mouse, pressing again) gives way; another pointer's waits.
      if (event.pointerId !== this.press.pointerId && event.pointerType !== 'mouse') return

      this.endPress()
    }

    // `Shift` + drag reaches here only with box zoom off, which gives it back to turning.
    const rotate = event.button === 2 || (event.button === 0 && (event.ctrlKey || event.shiftKey))

    if (event.button !== 0 && !rotate) return

    // No text selection when a drag crosses the page.
    event.preventDefault()
    this.setPointer(event.clientX, event.clientY)
    // The surface for this press: the flat map's plane follows its anchor.
    this.beginFrame(camera)
    const point = rotate ? this.pointUnder(event.clientX, event.clientY, new Vector3()) : this.grabPoint(event.clientX, event.clientY, new Vector3())

    if (point === null) return

    const groundUp = this.groundUpAt(point, new Vector3())

    this.press = {
      mode: rotate ? 'rotate' : 'pan',
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      point,
      groundUp,
      pendingXPixels: 0,
      pendingYPixels: 0,
      buttonBit: event.pointerType === 'mouse' ? (event.button === 2 ? 2 : 1) : 0,
    }
    if (rotate && event.pointerType === 'mouse') this.showPivotMarker(point)

    this.pointerMoved = false
    this.stopMotion()
    this.resetVelocity()
    this.onStart?.()
  }

  protected readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.element === null) return

    const press = this.press

    if (press !== null && event.pointerId !== press.pointerId) return

    // A lift the page never saw (released over an iframe, or away from the window), or the press's button let go while
    // another stays down, ends the drag.
    if (press !== null && press.buttonBit !== 0 && (event.buttons & press.buttonBit) === 0) {
      this.endPress()

      return
    }

    const previous = this.pointer

    if (press?.mode === 'rotate' && previous !== null) {
      press.pendingXPixels += event.clientX - previous.xPixels
      press.pendingYPixels += event.clientY - previous.yPixels
    }

    this.setPointer(event.clientX, event.clientY)
    if (press === null) return

    this.pointerMoved = true
  }

  protected readonly handlePointerUp = (event: PointerEvent): void => {
    const press = this.press

    if (press === null || event.pointerId !== press.pointerId) return

    // The travel since the last frame still moves the camera, and means the press was still moving.
    const pointer = this.pointer
    const camera = this.camera as PerspectiveCamera | null

    if (
      this.enabled &&
      camera !== null &&
      this.pointerMoved &&
      pointer !== null &&
      (pointer.xPixels !== this.appliedXPixels || pointer.yPixels !== this.appliedYPixels)
    ) {
      if (press.mode === 'rotate') this.rotate(camera, press)
      else this.drag(camera, press.point, this.screenRay(pointer.xPixels, pointer.yPixels), 0, 0)

      this.stillSeconds = 0
      this.stillFrames = 0
    }

    this.pointerMoved = false
    this.endPress()
    // A synthetic lift is the touch gestures taking over from one finger: no fling, and no tap.
    if (event.button < 0) return

    const travelledPixels = Math.hypot(event.clientX - press.startX, event.clientY - press.startY)
    const paused = this.isPaused()

    // A tap (or a double click's second press) never flings.
    if (!paused && travelledPixels > TAP_TOLERANCE_PIXELS && this.movingFrames >= FLING_MINIMUM_MOVING_FRAMES) this.startFling(press)

    // A turn is never a tap.
    if (press.mode === 'rotate') return

    if (travelledPixels > TAP_TOLERANCE_PIXELS) {
      this.lastTap = null

      return
    }

    this.handleTap(event.clientX, event.clientY, event.timeStamp)
  }

  /** Ends the press, and hides the pivot marker. */
  protected endPress(): void {
    this.press = null
    this.pivotMarker?.removeFromParent()
  }

  protected resetVelocity(): void {
    this.panVelocity.set(0, 0, 0)
    this.spinHeadingRadiansPerSecond = 0
    this.spinTiltRadiansPerSecond = 0
    this.stillSeconds = 0
    this.stillFrames = 0
    this.movingFrames = 0
    const pointer = this.pointer

    this.appliedXPixels = pointer?.xPixels ?? 0
    this.appliedYPixels = pointer?.yPixels ?? 0
  }

  /** True when the press has been held still long enough to stop. */
  protected isPaused(): boolean {
    return this.stillSeconds > FLING_MAXIMUM_PAUSE_SECONDS && this.stillFrames >= FLING_MINIMUM_PAUSE_FRAMES
  }

  /** Lets the drag or the turn just released go on, slowing down, when `damping` is on and it was moving. */
  protected startFling(press: PointerPress): void {
    if (!this.damping || !this.enabled || this.dampingFactor <= 0) return

    if (press.mode === 'pan') {
      const speed = this.panVelocity.length()

      if (speed === 0) return

      this.fling = 'pan'
      this.flingStopSpeed = speed * FLING_STOP_SHARE

      return
    }

    const speed = Math.hypot(this.spinHeadingRadiansPerSecond, this.spinTiltRadiansPerSecond)

    if (speed === 0) return

    this.fling = 'spin'
    this.flingStopSpeed = speed * FLING_STOP_SHARE
    this.spinPivot.copy(press.point)
    this.spinGroundUp.copy(press.groundUp)
  }

  /** Keeps the pointer's latest position, in client pixels, in place. */
  protected setPointer(xPixels: number, yPixels: number): void {
    const pointer = (this.pointer ??= { xPixels, yPixels })

    pointer.xPixels = xPixels
    pointer.yPixels = yPixels
  }

  /** Shows the ring at the pivot (drawn facing the screen). */
  protected showPivotMarker(point: Vector3): void {
    const marker = (this.pivotMarker ??= createPivotMarker())

    marker.position.copy(point)
    marker.updateMatrixWorld()
    this.earth.add(marker)
  }

  protected handleTap(xPixels: number, yPixels: number, timeMilliseconds: number): void {
    const last = this.lastTap
    const isDouble =
      last !== null &&
      timeMilliseconds - last.timeMilliseconds < DOUBLE_CLICK_MILLISECONDS &&
      Math.hypot(xPixels - last.xPixels, yPixels - last.yPixels) < DOUBLE_CLICK_PIXELS

    this.lastTap = isDouble ? null : { timeMilliseconds, xPixels, yPixels }
    if (!isDouble || !this.doubleClickZoom || this.camera === null) return

    const point = this.pointUnder(xPixels, yPixels, new Vector3())

    if (point === null) return

    this.doubleClick = { point, startDistanceMeters: this.camera.position.distanceTo(point), elapsedSeconds: 0 }
    this.onStart?.()
  }

  protected readonly handleWheel = (event: WheelEvent): void => {
    if (!this.enabled) return

    event.preventDefault()
    this.setPointer(event.clientX, event.clientY)
    this.doubleClick = null
    // A fling would only speed up on screen as the camera nears the ground.
    this.fling = 'none'
    const pixels = event.deltaMode === 2 ? event.deltaY * 800 : event.deltaMode === 1 ? event.deltaY * 40 : event.deltaY

    this.wheelPixels += pixels
    this.onStart?.()
  }

  protected readonly handleContextMenu = (event: Event): void => {
    if (this.enabled) event.preventDefault()
  }

  update(deltaSeconds = 1 / 60): void {
    const camera = this.camera as PerspectiveCamera | null

    if (camera === null || !camera.isPerspectiveCamera) return

    if (!this.enabled) {
      // Handed to the other view (or a morph): input from before stays there.
      this.endPress()
      this.stopMotion()

      return
    }

    camera.updateMatrixWorld()
    this.beginFrame(camera)
    let moved = false
    const press = this.press
    const pointer = this.pointer
    // A move that did not travel (pressure only, or the same place again) measures nothing.
    const travelled =
      press !== null && this.pointerMoved && pointer !== null && (pointer.xPixels !== this.appliedXPixels || pointer.yPixels !== this.appliedYPixels)

    if (press !== null) this.stillSeconds += deltaSeconds

    if (travelled) {
      // The travel took the time since the last one, not one frame: events and frames come at their own rates.
      const travelSeconds = this.stillSeconds
      const smoothing = 1 - (1 - VELOCITY_SMOOTHING) ** (travelSeconds * 60)

      if (press.mode === 'pan') {
        this.drag(camera, press.point, this.screenRay(pointer.xPixels, pointer.yPixels), travelSeconds, smoothing)
        moved = true
      } else this.rotate(camera, press, travelSeconds, smoothing)

      this.appliedXPixels = pointer.xPixels
      this.appliedYPixels = pointer.yPixels
      this.pointerMoved = false
      this.stillSeconds = 0
      this.stillFrames = 0
      this.movingFrames++
    } else if (press !== null) {
      this.pointerMoved = false
      this.stillFrames++
      // Held still long enough, the press stops: a release flings nothing until it moves again for a few frames.
      if (this.isPaused()) {
        this.panVelocity.set(0, 0, 0)
        this.spinHeadingRadiansPerSecond = 0
        this.spinTiltRadiansPerSecond = 0
        this.movingFrames = 0
      }
    } else if (this.fling !== 'none') {
      moved = this.stepFling(camera, deltaSeconds)
    }

    if (this.wheelPixels !== 0) {
      const pixels = this.wheelPixels

      this.wheelPixels = 0
      this.zoom(camera, pixels)
      moved = true
    }

    if (this.doubleClick !== null) {
      this.stepDoubleClickZoom(camera, deltaSeconds)
      moved = true
    }

    this.settle(camera, moved)
  }

  /**
   * A turn's step: the pointer's travel since the last frame, a full turn per element height, about the pivot. Across
   * turns the heading; up tilts towards the horizon.
   */
  protected rotate(camera: Camera, press: PointerPress, travelSeconds = 0, smoothing = VELOCITY_SMOOTHING): void {
    const radiansPerPixel = (2 * Math.PI) / Math.max(this.element?.clientHeight ?? 1, 1)
    const headingRadians = press.pendingXPixels * radiansPerPixel
    const tiltRadians = -press.pendingYPixels * radiansPerPixel

    this.updateTiltRange()
    // The tilt a limit held back is not part of the speed.
    const appliedTiltRadians = rotateAroundPivot(
      camera,
      press.point,
      press.groundUp,
      headingRadians,
      tiltRadians,
      this.minimumTiltRadians,
      this.rangeMaximumTiltRadians,
    )

    press.pendingXPixels = 0
    press.pendingYPixels = 0
    if (travelSeconds <= 0) return

    this.spinHeadingRadiansPerSecond = MathUtils.lerp(this.spinHeadingRadiansPerSecond, headingRadians / travelSeconds, smoothing)
    this.spinTiltRadiansPerSecond = MathUtils.lerp(this.spinTiltRadiansPerSecond, appliedTiltRadians / travelSeconds, smoothing)
  }

  /**
   * One frame of the fling: the drag or the turn goes on at the release's speed, which `dampingFactor` slows down until
   * it is too slow to see. Returns true for a pan (the camera is then settled as moved; a turn is already level).
   */
  protected stepFling(camera: PerspectiveCamera, deltaSeconds: number): boolean {
    const retention = dampingRetention(this.dampingFactor, deltaSeconds)

    if (this.fling === 'pan') {
      this.stepPanFling(camera, deltaSeconds)
      this.panVelocity.multiplyScalar(retention)
      if (this.panVelocity.length() < this.flingStopSpeed) this.fling = 'none'

      return true
    }

    this.updateTiltRange()
    rotateAroundPivot(
      camera,
      this.spinPivot,
      this.spinGroundUp,
      this.spinHeadingRadiansPerSecond * deltaSeconds,
      this.spinTiltRadiansPerSecond * deltaSeconds,
      this.minimumTiltRadians,
      this.rangeMaximumTiltRadians,
    )
    this.spinHeadingRadiansPerSecond *= retention
    this.spinTiltRadiansPerSecond *= retention
    if (Math.hypot(this.spinHeadingRadiansPerSecond, this.spinTiltRadiansPerSecond) < this.flingStopSpeed) this.fling = 'none'

    return false
  }

  /**
   * Works out the tilt range into `minimumTiltRadians` and `rangeMaximumTiltRadians`, in radians from looking straight
   * down: up to `maximumTiltRadians`, narrowed to the camera's tilt limits (`earth.camera.setLimits`), which win when the
   * two do not overlap.
   */
  protected updateTiltRange(): void {
    const { minimumTiltDegrees, maximumTiltDegrees } = this.earth.camera.getLimits()
    const minimumTiltRadians = minimumTiltDegrees === undefined ? 0 : Math.max(0, MathUtils.degToRad(minimumTiltDegrees))
    const maximumTiltRadians =
      maximumTiltDegrees === undefined ? this.maximumTiltRadians : Math.min(this.maximumTiltRadians, MathUtils.degToRad(maximumTiltDegrees))

    this.minimumTiltRadians = minimumTiltRadians
    this.rangeMaximumTiltRadians = Math.max(maximumTiltRadians, minimumTiltRadians)
  }

  /** Halves the distance to the double-clicked point over `DOUBLE_CLICK_ZOOM_SECONDS`, easing out. */
  protected stepDoubleClickZoom(camera: Camera, deltaSeconds: number): void {
    const zoom = this.doubleClick!

    zoom.elapsedSeconds = Math.min(zoom.elapsedSeconds + deltaSeconds, DOUBLE_CLICK_ZOOM_SECONDS)
    const progress = 1 - (1 - zoom.elapsedSeconds / DOUBLE_CLICK_ZOOM_SECONDS) ** 3
    const targetDistance = Math.max(zoom.startDistanceMeters * 0.5 ** progress, this.minimumHeightMeters)
    const distance = camera.position.distanceTo(zoom.point)

    if (distance > 0) camera.position.lerp(zoom.point, 1 - targetDistance / distance)

    camera.updateMatrixWorld()
    if (zoom.elapsedSeconds >= DOUBLE_CLICK_ZOOM_SECONDS) this.doubleClick = null
  }

  /** The nearest point of `pickableObjects` under the pointer (client pixels), into `target`; null when none is there. */
  protected pickObject(clientX: number, clientY: number, target: Vector3): Vector3 | null {
    if (this.pickableObjects.length === 0 || this.element === null || this.camera === null) return null

    raycaster.ray.copy(this.screenRay(clientX, clientY))
    raycaster.camera = this.camera
    intersections.length = 0
    raycaster.intersectObjects(this.pickableObjects, true, intersections)
    const nearest = intersections[0]

    intersections.length = 0

    return nearest === undefined ? null : target.copy(nearest.point)
  }

  /** The ray from the camera through a point of the element, in client pixels. */
  protected screenRay(clientX: number, clientY: number): Ray {
    const rect = this.element!.getBoundingClientRect()

    screenPoint.set(((clientX - rect.left) / rect.width) * 2 - 1, 1 - ((clientY - rect.top) / rect.height) * 2)

    return getScreenRay(this.camera!, screenPoint)
  }

  dispose(): void {
    this.detach()
    if (this.pivotMarker !== null) {
      this.pivotMarker.geometry.dispose()
      ;(this.pivotMarker.material as Material).dispose()
      this.pivotMarker = null
    }
  }
}
