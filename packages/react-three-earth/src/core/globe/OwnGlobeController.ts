import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Vector2, Vector3, type Camera, type PerspectiveCamera } from 'three'

import { toCartesian } from '../camera.js'
import type { CameraController } from '../CameraController.js'
import type { Earth } from '../Earth.js'
import { getScreenRay } from '../TouchGestures.js'
import {
  dragGlobe,
  EARTH_RADIUS_METERS,
  fitGlobeClippingPlanes,
  globeFillDistanceMeters,
  intersectSphereOrHorizon,
  keepAboveGround,
  levelCamera,
  maximumGlobeDistanceMeters,
  riseAroundPoint,
  zoomOutFromCenter,
  zoomTowards,
} from './globeMotion.js'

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

const screenPoint = new Vector2()
const pointerDirection = new Vector3()
const grabbed = new Vector3()
const zoomPoint = new Vector3()
const cartographic = { lat: 0, lon: 0, height: 0 }

interface Press {
  pointerId: number
  startX: number
  startY: number
  /** The globe point grabbed at the press, on the terrain where it shows: a drag keeps it under the pointer. */
  grabbedPoint: Vector3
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
 * Not yet: rotating and tilting with the right button, the fling after a drag, the pivot marker. Internal until it
 * replaces `GlobeController`; the playground's `?controls=own` uses it.
 */
export class OwnGlobeController implements CameraController {
  enabled = true
  onStart: (() => void) | null = null
  doubleClickZoom = true
  damping = true
  /** Steepest tilt away from looking straight down, in radians, for the keyboard and two-finger tilts. Default: 80°. */
  maximumTiltRadians = MathUtils.degToRad(80)
  /** Lowest the camera goes above the ground, in metres. Default: 10. */
  minimumHeightMeters = 10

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

  constructor(protected readonly earth: Earth) {}

  get panning(): boolean {
    return this.press !== null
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
    this.press = null
    this.lastTap = null
  }

  stopMotion(): void {
    this.wheelPixels = 0
    this.doubleClick = null
  }

  protected readonly handlePointerDown = (event: PointerEvent): void => {
    if (!this.enabled || event.button > 0 || !event.isPrimary || this.camera === null) return
    // No text selection when a drag crosses the page.
    event.preventDefault()
    this.pointer = { xPixels: event.clientX, yPixels: event.clientY }
    const grabbedPoint = this.grabPoint(event.clientX, event.clientY, new Vector3())
    if (grabbedPoint === null) return
    this.press = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, grabbedPoint }
    this.pointerMoved = false
    this.doubleClick = null
    this.wheelPixels = 0
    this.onStart?.()
  }

  protected readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.element === null) return
    const press = this.press
    if (press !== null && event.pointerId !== press.pointerId) return
    // A lift the page never saw (released over an iframe, or away from the window) ends the drag.
    if (press !== null && event.pointerType === 'mouse' && event.buttons === 0) {
      this.press = null
      return
    }
    this.pointer = { xPixels: event.clientX, yPixels: event.clientY }
    if (press !== null) this.pointerMoved = true
  }

  protected readonly handlePointerUp = (event: PointerEvent): void => {
    const press = this.press
    if (press === null || event.pointerId !== press.pointerId) return
    this.press = null
    // A synthetic lift (the touch gestures taking over from one finger) is not a tap.
    if (event.button < 0) return
    if (Math.hypot(event.clientX - press.startX, event.clientY - press.startY) > TAP_TOLERANCE_PIXELS) {
      this.lastTap = null
      return
    }
    this.handleTap(event.clientX, event.clientY, event.timeStamp)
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
    this.pointer = { xPixels: event.clientX, yPixels: event.clientY }
    this.doubleClick = null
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
      this.press = null
      this.stopMotion()
      return
    }
    camera.updateMatrixWorld()
    let moved = false
    if (this.press !== null && this.pointerMoved && this.pointer !== null) {
      dragGlobe(camera, this.press.grabbedPoint, this.screenRay(this.pointer.xPixels, this.pointer.yPixels))
      this.pointerMoved = false
      moved = true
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

  /** Lifts the camera above the terrain under it (one height read from the visible tiles). */
  protected keepAboveTerrain(camera: Camera): void {
    WGS84_ELLIPSOID.getPositionToCartographic(camera.position, cartographic)
    const ground = this.earth.terrain?.sampleElevation(cartographic.lon, cartographic.lat)
    // No tile loaded under the camera: nothing to stay above yet.
    if (ground !== undefined && ground !== null) keepAboveGround(camera, ground, this.minimumHeightMeters)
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
  }
}
