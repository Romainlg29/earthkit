import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Quaternion, Vector2, Vector3, type Camera, type Material, type Mesh, type PerspectiveCamera } from 'three'

import { toCartesian } from '../camera.js'
import type { CameraController } from '../CameraController.js'
import type { Earth } from '../Earth.js'
import { applyTwoFingerTilt, applyTwoFingerTransformOnGlobe, getScreenRay, type TwoFingerFrame } from '../TouchGestures.js'
import {
  angularVelocityOf,
  dampingRetention,
  dragGlobe,
  EARTH_RADIUS_METERS,
  fitGlobeClippingPlanes,
  globeFillDistanceMeters,
  intersectSphereOrHorizon,
  keepAboveGround,
  levelCamera,
  maximumGlobeDistanceMeters,
  riseAroundPoint,
  rotateAroundPivot,
  spinAboutCenter,
  zoomOutFromCenter,
  zoomTowards,
} from './globeMotion.js'
import { createPivotMarker } from './pivotMarker.js'

/** A wheel notch (100 pixels) zooms in by 6.25 % of the distance; pixels compound, so a frame's sum is a frame rate's. */
const WHEEL_SCALE_PER_PIXEL = Math.log(1 - 0.0625) / 100
/** A double click or a double tap halves the distance to the point, over this long. */
const DOUBLE_CLICK_ZOOM_SECONDS = 0.25
/** Two presses this close in time and place are a double click or a double tap. */
const DOUBLE_CLICK_MILLISECONDS = 300
const DOUBLE_CLICK_PIXELS = 30
/** A press that moves less than this is a tap or a click. */
const TAP_TOLERANCE_PIXELS = 3
/** Above this height a zoom out moves away from the Earth's centre rather than around the point under the pointer. */
const ZOOM_OUT_AROUND_POINT_MAXIMUM_HEIGHT_METERS = 600_000
/** A press held still this long, in frames' time, stops: its release is not a fling. */
const FLING_MAXIMUM_PAUSE_SECONDS = 0.08
/** A fling ends once its speed falls below this share of its speed at the release. */
const FLING_STOP_SHARE = 0.02
/** How much of the speed measured over a sixtieth of a second goes into the drag's velocity; the rest is the time before. */
const VELOCITY_SMOOTHING = 0.6
/** After a pause, this many frames with travel before a release flings: a twitch is not a fling. */
const FLING_MINIMUM_MOVING_FRAMES = 2

const screenPoint = new Vector2()
const pointerDirection = new Vector3()
const gesturePivot = new Vector3()
const gestureUp = new Vector3()
const screenCenter = new Vector2(0, 0)
const zoomPoint = new Vector3()
const cartographic = { lat: 0, lon: 0, height: 0 }
const appliedTurn = new Quaternion()
const frameVelocity = new Vector3()

interface Press {
  /** `pan` drags the globe; `rotate` (the right button, or Ctrl with the left) turns and tilts about the pivot. */
  mode: 'pan' | 'rotate'
  pointerId: number
  startX: number
  startY: number
  /**
   * Pan: the globe point grabbed at the press, on the terrain where it shows, which a drag keeps under the pointer.
   * Rotate: the point turned about, under the pointer at the press.
   */
  point: Vector3
  /** Rotate: the ground's normal at the pivot. */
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
 * Our own camera controller on the globe, replacing 3DTilesRenderer's `GlobeControls` step by step: a mouse or one-finger
 * drag turns the globe under the pointer (the point grabbed stays under it), the wheel zooms to the pointer, and a double
 * click or a double tap zooms in on that point. A zoom out near the ground keeps heading and pitch; far out it moves away
 * from the Earth's centre, turning the camera towards it so the globe stays in view. The camera stays above the terrain
 * (one height read per frame, no raycast), and the near and far planes follow it.
 *
 * The right button (or Ctrl with the left) turns the view about the point under the pointer, marked by a ring: across
 * turns the heading, up and down tilts, within `maximumTiltRadians` and the camera's tilt limits. Two fingers pan, pinch,
 * twist and tilt.
 *
 * With `damping`, a drag or a turn let go while moving goes on, slowing down by `dampingFactor`. Internal until it replaces `GlobeController`; the playground's `?controls=own` uses it.
 */
export class OwnGlobeController implements CameraController {
  enabled = true
  onStart: (() => void) | null = null
  doubleClickZoom = true
  damping = true
  /** Steepest tilt away from looking straight down, in radians, for the mouse, keyboard and two-finger tilts. Default: 80°. */
  maximumTiltRadians = MathUtils.degToRad(80)
  /** Lowest the camera goes above the ground, in metres. Default: 10. */
  minimumHeightMeters = 10
  /**
   * With `damping`, the share of a fling's speed lost every sixtieth of a second after a drag or a turn is let go
   * moving; 0 (or less) flings nothing. Default: 0.15.
   */
  dampingFactor = 0.15

  protected camera: Camera | null = null
  protected element: HTMLElement | null = null
  protected savedTouchAction = ''
  protected press: Press | null = null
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
  /** The last frame's length, in seconds: a pause is longer than one and a half of them. */
  protected lastDeltaSeconds = 1 / 60
  /** Frames with travel since the press began or last paused. */
  protected movingFrames = 0
  /** Where the press last travelled to, in client pixels. */
  protected appliedXPixels = 0
  protected appliedYPixels = 0
  /** A drag's angular velocity about the Earth's centre (radians per second along its axis), smoothed over frames. */
  protected panVelocity = new Vector3()
  /** A turn's heading and tilt speeds, in radians per second, smoothed over frames. */
  protected spinHeadingRadiansPerSecond = 0
  protected spinTiltRadiansPerSecond = 0
  /** The motion that goes on after a release, slowing down: none, the globe turning on, or the view turning about `spinPivot`. */
  protected fling: 'none' | 'pan' | 'spin' = 'none'
  protected flingStopSpeed = 0
  protected spinPivot = new Vector3()
  protected spinGroundUp = new Vector3()
  /** The last terrain height read under the camera, with what it was read for, so a still camera reads nothing. */
  protected groundHeightMeters: number | null = null
  protected groundLongitudeRadians = Number.NaN
  protected groundLatitudeRadians = Number.NaN
  protected groundTilesVersion = -1
  protected groundTerrain: unknown = null

  constructor(protected readonly earth: Earth) {}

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
    if (!this.enabled || !event.isPrimary || this.camera === null) return
    if (this.press !== null) {
      // A press whose lift never came (the same pointer, or the mouse, pressing again) gives way; another pointer's waits.
      if (event.pointerId !== this.press.pointerId && event.pointerType !== 'mouse') return
      this.endPress()
    }
    const rotate = event.button === 2 || (event.button === 0 && event.ctrlKey)
    if (event.button !== 0 && !rotate) return
    // No text selection when a drag crosses the page.
    event.preventDefault()
    this.setPointer(event.clientX, event.clientY)
    // A turn needs ground under the pointer; a pan grabs the horizon on the sky.
    const point = rotate ? this.pointUnder(event.clientX, event.clientY, new Vector3()) : this.grabPoint(event.clientX, event.clientY, new Vector3())
    if (point === null) return
    const groundUp = WGS84_ELLIPSOID.getPositionToNormal(point, new Vector3())
    this.press = { mode: rotate ? 'rotate' : 'pan', pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, point, groundUp, pendingXPixels: 0, pendingYPixels: 0, buttonBit: event.pointerType === 'mouse' ? (event.button === 2 ? 2 : 1) : 0 }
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
    if (press !== null && press.mode === 'rotate' && previous !== null) {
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
    if (this.enabled && this.camera !== null && this.pointerMoved && pointer !== null && (pointer.xPixels !== this.appliedXPixels || pointer.yPixels !== this.appliedYPixels)) {
      if (press.mode === 'rotate') this.rotate(this.camera, press)
      else dragGlobe(this.camera, press.point, this.screenRay(pointer.xPixels, pointer.yPixels))
      this.stillSeconds = 0
    }
    this.pointerMoved = false
    this.endPress()
    // A synthetic lift is the touch gestures taking over from one finger: no fling, and no tap.
    if (event.button < 0) return
    const travelledPixels = Math.hypot(event.clientX - press.startX, event.clientY - press.startY)
    const paused = this.stillSeconds > Math.max(FLING_MAXIMUM_PAUSE_SECONDS, 1.5 * this.lastDeltaSeconds)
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
    this.movingFrames = 0
    const pointer = this.pointer
    this.appliedXPixels = pointer?.xPixels ?? 0
    this.appliedYPixels = pointer?.yPixels ?? 0
  }

  /** Lets the drag or the turn just released go on, slowing down, when `damping` is on and it was moving. */
  protected startFling(press: Press): void {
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

  protected showPivotMarker(point: Vector3): void {
    const marker = (this.pivotMarker ??= createPivotMarker())
    marker.position.copy(point)
    marker.updateMatrixWorld()
    this.earth.add(marker)
  }

  protected handleTap(xPixels: number, yPixels: number, timeMilliseconds: number): void {
    const last = this.lastTap
    const isDouble = last !== null && timeMilliseconds - last.timeMilliseconds < DOUBLE_CLICK_MILLISECONDS && Math.hypot(xPixels - last.xPixels, yPixels - last.yPixels) < DOUBLE_CLICK_PIXELS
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
    // The fling turns about the Earth's centre: closer in, it would only speed up on screen.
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
    if (camera === null || camera.isPerspectiveCamera !== true) return
    if (!this.enabled) {
      // Handed to the other view (or a morph): input from before stays there.
      this.endPress()
      this.stopMotion()
      return
    }
    camera.updateMatrixWorld()
    this.lastDeltaSeconds = deltaSeconds
    // A turn about the pivot's normal is already level; levelling it again about the camera's would drift the pivot.
    let moved = false
    const press = this.press
    const pointer = this.pointer
    // A move that did not travel (pressure only, or the same place again) measures nothing.
    const travelled = press !== null && this.pointerMoved && pointer !== null && (pointer.xPixels !== this.appliedXPixels || pointer.yPixels !== this.appliedYPixels)
    if (press !== null) this.stillSeconds += deltaSeconds
    if (travelled) {
      // The travel took the time since the last one, not one frame: events and frames come at their own rates.
      const travelSeconds = this.stillSeconds
      const smoothing = 1 - (1 - VELOCITY_SMOOTHING) ** (travelSeconds * 60)
      if (press.mode === 'pan') {
        dragGlobe(camera, press.point, this.screenRay(pointer.xPixels, pointer.yPixels), appliedTurn)
        this.panVelocity.lerp(angularVelocityOf(appliedTurn, travelSeconds, frameVelocity), smoothing)
        moved = true
      } else this.rotate(camera, press, travelSeconds, smoothing)
      this.appliedXPixels = pointer.xPixels
      this.appliedYPixels = pointer.yPixels
      this.pointerMoved = false
      this.stillSeconds = 0
      this.movingFrames++
    } else if (press !== null) {
      this.pointerMoved = false
      // Held still long enough, the press stops: a release flings nothing until it moves again for a few frames.
      if (this.stillSeconds > Math.max(FLING_MAXIMUM_PAUSE_SECONDS, 1.5 * deltaSeconds)) {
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
    if (moved) levelCamera(camera)
    this.keepAboveTerrain(camera)
    fitGlobeClippingPlanes(camera)
  }

  /**
   * A turn's step: the pointer's travel since the last frame, a full turn per element height, about the pivot. Across
   * turns the heading; up tilts towards the horizon.
   */
  protected rotate(camera: Camera, press: Press, travelSeconds = 0, smoothing = VELOCITY_SMOOTHING): void {
    const radiansPerPixel = (2 * Math.PI) / Math.max(this.element?.clientHeight ?? 1, 1)
    const headingRadians = press.pendingXPixels * radiansPerPixel
    const tiltRadians = -press.pendingYPixels * radiansPerPixel
    this.updateTiltRange()
    // The tilt a limit held back is not part of the speed.
    const appliedTiltRadians = rotateAroundPivot(camera, press.point, press.groundUp, headingRadians, tiltRadians, this.minimumTiltRadians, this.rangeMaximumTiltRadians)
    press.pendingXPixels = 0
    press.pendingYPixels = 0
    if (travelSeconds <= 0) return
    this.spinHeadingRadiansPerSecond = MathUtils.lerp(this.spinHeadingRadiansPerSecond, headingRadians / travelSeconds, smoothing)
    this.spinTiltRadiansPerSecond = MathUtils.lerp(this.spinTiltRadiansPerSecond, appliedTiltRadians / travelSeconds, smoothing)
  }

  /**
   * One frame of the fling: the globe or the view goes on turning at the release's speed, which `dampingFactor` slows
   * down until it is too slow to see. Returns true when the camera should be levelled (a pan; a turn is already level).
   */
  protected stepFling(camera: Camera, deltaSeconds: number): boolean {
    const retention = dampingRetention(this.dampingFactor, deltaSeconds)
    if (this.fling === 'pan') {
      spinAboutCenter(camera, this.panVelocity, deltaSeconds)
      this.panVelocity.multiplyScalar(retention)
      if (this.panVelocity.length() < this.flingStopSpeed) this.fling = 'none'
      return true
    }
    this.updateTiltRange()
    rotateAroundPivot(camera, this.spinPivot, this.spinGroundUp, this.spinHeadingRadiansPerSecond * deltaSeconds, this.spinTiltRadiansPerSecond * deltaSeconds, this.minimumTiltRadians, this.rangeMaximumTiltRadians)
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
    const maximumTiltRadians = maximumTiltDegrees === undefined ? this.maximumTiltRadians : Math.min(this.maximumTiltRadians, MathUtils.degToRad(maximumTiltDegrees))
    this.minimumTiltRadians = minimumTiltRadians
    this.rangeMaximumTiltRadians = Math.max(maximumTiltRadians, minimumTiltRadians)
  }

  applyTwoFingerGesture(gesture: TwoFingerFrame): void {
    const camera = this.camera as PerspectiveCamera | null
    if (camera === null || camera.isPerspectiveCamera !== true) return
    this.stopMotion()
    if (gesture.mode === 'transform') {
      const maximumHeightMeters = Math.max(maximumGlobeDistanceMeters(camera) - WGS84_ELLIPSOID.radius.x, this.minimumHeightMeters)
      applyTwoFingerTransformOnGlobe(camera, gesture, { minimumHeightMeters: this.minimumHeightMeters, maximumHeightMeters })
      return
    }
    if (WGS84_ELLIPSOID.intersectRay(getScreenRay(camera, screenCenter), gesturePivot) === null) return
    WGS84_ELLIPSOID.getPositionToNormal(gesturePivot, gestureUp)
    this.updateTiltRange()
    applyTwoFingerTilt(camera, gesture, gesturePivot, gestureUp, this.rangeMaximumTiltRadians)
  }

  /**
   * One zoom step to the pointer, for a wheel's `pixels` (negative in, positive out): in, towards the point under the
   * pointer; out, the height above it grows by as much as an equal step in would shrink it.
   */
  protected zoom(camera: PerspectiveCamera, pixels: number): void {
    const pointer = this.pointer
    const point = pointer === null ? null : this.pointUnder(pointer.xPixels, pointer.yPixels, zoomPoint)
    if (pixels < 0) {
      const share = 1 - Math.exp(-pixels * WHEEL_SCALE_PER_PIXEL)
      if (point !== null) zoomTowards(camera, point, share, this.minimumHeightMeters)
      // Into the sky: towards the Earth's centre, by the share of the height.
      else zoomOutFromCenter(camera, -share, Infinity)
      return
    }
    const outShare = Math.exp(-pixels * WHEEL_SCALE_PER_PIXEL) - 1
    const heightMeters = camera.position.length() - EARTH_RADIUS_METERS
    if (heightMeters <= ZOOM_OUT_AROUND_POINT_MAXIMUM_HEIGHT_METERS && pointer !== null) {
      pointerDirection.copy(this.screenRay(pointer.xPixels, pointer.yPixels).direction)
      riseAroundPoint(camera, point, pointerDirection, outShare)
      return
    }
    // Far out, the camera turns towards the centre as it nears the farthest distance, more for a bigger step.
    const maximumDistanceMeters = maximumGlobeDistanceMeters(camera)
    const fillDistanceMeters = globeFillDistanceMeters(camera)
    const distanceAmount = MathUtils.clamp(MathUtils.mapLinear(camera.position.length(), fillDistanceMeters, maximumDistanceMeters, 0, 1), 0, 1)
    const stepAmount = MathUtils.clamp(outShare * 8, 0, 1)
    zoomOutFromCenter(camera, outShare, maximumDistanceMeters, 0.4 * distanceAmount * stepAmount)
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

  /**
   * Lifts the camera above the terrain under it: one height read from the visible tiles, read again only when the camera
   * moved across the ground or the visible tiles changed.
   */
  protected keepAboveTerrain(camera: Camera): void {
    const terrain = this.earth.terrain
    if (terrain === null || terrain === undefined) return
    WGS84_ELLIPSOID.getPositionToCartographic(camera.position, cartographic)
    if (
      cartographic.lon !== this.groundLongitudeRadians ||
      cartographic.lat !== this.groundLatitudeRadians ||
      terrain !== this.groundTerrain ||
      terrain.visibleTilesVersion !== this.groundTilesVersion
    ) {
      this.groundTerrain = terrain
      this.groundHeightMeters = terrain.sampleElevation(cartographic.lon, cartographic.lat)
      this.groundLongitudeRadians = cartographic.lon
      this.groundLatitudeRadians = cartographic.lat
      this.groundTilesVersion = terrain.visibleTilesVersion
    }
    // No tile loaded under the camera: nothing to stay above yet.
    if (this.groundHeightMeters !== null) keepAboveGround(camera, this.groundHeightMeters, this.minimumHeightMeters)
  }

  /** The ray from the camera through a point of the element, in client pixels. */
  protected screenRay(clientX: number, clientY: number) {
    const rect = this.element!.getBoundingClientRect()
    screenPoint.set(((clientX - rect.left) / rect.width) * 2 - 1, 1 - ((clientY - rect.top) / rect.height) * 2)
    return getScreenRay(this.camera!, screenPoint)
  }

  /** The point under the pointer: on the loaded terrain, or the ellipsoid where none is loaded. Null on the sky. */
  protected pointUnder(clientX: number, clientY: number, target: Vector3): Vector3 | null {
    const element = this.element
    if (element === null || !this.earth.camera.ready) return null
    const rect = element.getBoundingClientRect()
    const position = this.earth.unproject({ xPixels: clientX - rect.left, yPixels: clientY - rect.top })
    return position === null ? null : toCartesian(position, target)
  }

  /** The point a press grabs: the one under it, or on the sky the globe's horizon nearest the pointer. */
  protected grabPoint(clientX: number, clientY: number, target: Vector3): Vector3 | null {
    if (this.element === null) return null
    return this.pointUnder(clientX, clientY, target) ?? intersectSphereOrHorizon(this.screenRay(clientX, clientY), WGS84_ELLIPSOID.radius.x, target)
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
