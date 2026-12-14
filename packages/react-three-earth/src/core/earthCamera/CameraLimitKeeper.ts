import { Vector3, type Camera } from 'three'

import { constrainView, hasCameraLimits, validateCameraLimits, type CameraLimits } from '../cameraLimits.js'
import type { EarthCamera, MapView, MapViewChange } from '../EarthCamera.js'

/** Differences below these are rounding, not a view outside the limits (re-reading a placed view is not exact). */
const LIMIT_TOLERANCE_ZOOM = 1e-6
const LIMIT_TOLERANCE_DEGREES = 1e-6
/** Halvings that find where a move crossed a zoom limit: 1/4096 of the move. */
const ZOOM_LIMIT_BISECTION_STEPS = 12
/** A step that changes the camera's distance to the ground by more than this share is a zoom. */
const ZOOM_STEP_DISTANCE_SHARE = 0.01

const limitStart = new Vector3()
const limitEnd = new Vector3()

/** The parts of an `EarthCamera` its limits read and move. */
export interface CameraLimitKeeperOptions {
  camera: EarthCamera
  requireCamera: () => Camera
  /** The camera's `readView`, so a subclass override reads every view the limits check. */
  readView: (followTerrain: boolean) => MapView
  /** The camera's `placeView`, so a subclass override places the view the limits move to. */
  placeView: (change: MapViewChange) => void
}

/**
 * Keeps an `EarthCamera` inside its limits: holds them, and moves the camera back inside when it left them.
 *
 * @internal
 */
export class CameraLimitKeeper {
  limits: CameraLimits = {}
  /** The camera's world matrix and viewport when the limits were last checked: unchanged means nothing to check. */
  protected readonly checkedMatrix = new Float64Array(18)
  protected checked = false
  /** The view's distance at the last check, to tell a zoom step from a pan. */
  protected checkedDistanceMeters = 0

  constructor(protected readonly options: CameraLimitKeeperOptions) {}

  /** True when at least one limit is set. */
  get active(): boolean {
    return hasCameraLimits(this.limits)
  }

  set(limits: CameraLimits): void {
    this.limits = validateCameraLimits(limits)
    this.checked = false
  }

  /** The next check reads the camera again from where it is, holding it around the centre rather than along a move. */
  invalidate(): void {
    this.checked = false
  }

  /**
   * `EarthCamera.applyLimits` once nothing else holds the camera.
   *
   * @hot
   */
  apply(): boolean {
    const camera = this.options.requireCamera()

    camera.updateMatrixWorld()
    if (this.checked && !this.cameraChangedSinceCheck(camera)) return false

    let view = this.options.camera.getView()
    const moved = this.cutZoomStep(camera, view)

    if (moved) view = this.options.camera.getView()

    const held = this.holdInside(camera, view)

    this.checkedDistanceMeters = view.distanceMeters
    this.rememberCheckedCamera(camera)

    return moved || held
  }

  /**
   * A step of the controls (a wheel tick, a pinch) that changed the distance to the ground and crossed a zoom limit is
   * cut short there. A jump, or a pan that crosses a limit because zoom follows latitude, is held around the centre.
   */
  protected cutZoomStep(camera: Camera, view: MapView): boolean {
    const step = this.checked ? camera.position.distanceTo(limitStart.set(this.checkedMatrix[12]!, this.checkedMatrix[13]!, this.checkedMatrix[14]!)) : Infinity
    const zoomStep = Math.abs(view.distanceMeters - this.checkedDistanceMeters) > ZOOM_STEP_DISTANCE_SHARE * view.distanceMeters

    if (!this.outsideZoomLimits(view.zoom) || !zoomStep || step >= view.distanceMeters || !this.checkedViewportUnchanged()) return false

    return this.cutMoveAtZoomLimit(view.zoom)
  }

  /** Places the view inside the limits when it is outside: tilt and the centre held around the centre of the screen. */
  protected holdInside(camera: Camera, view: MapView): boolean {
    const limited = constrainView(view, this.limits)
    const outside =
      Math.abs(limited.zoom - view.zoom) > LIMIT_TOLERANCE_ZOOM ||
      Math.abs(limited.pitchDegrees - view.pitchDegrees) > LIMIT_TOLERANCE_DEGREES ||
      Math.abs(limited.center[0] - view.center[0]) > LIMIT_TOLERANCE_DEGREES ||
      Math.abs(limited.center[1] - view.center[1]) > LIMIT_TOLERANCE_DEGREES

    if (!outside) return false

    const centerMoved = limited.center[0] !== view.center[0] || limited.center[1] !== view.center[1]
    const heightMeters = centerMoved ? (this.options.camera.queryTerrainElevation(limited.center) ?? view.center[2]) : view.center[2]

    this.options.placeView({
      center: [limited.center[0], limited.center[1], heightMeters],
      zoom: limited.zoom,
      headingDegrees: view.headingDegrees,
      pitchDegrees: limited.pitchDegrees,
    })
    camera.updateMatrixWorld()

    return true
  }

  protected outsideZoomLimits(zoom: number): boolean {
    const { minimumZoom, maximumZoom } = this.limits

    return (minimumZoom !== undefined && zoom < minimumZoom - LIMIT_TOLERANCE_ZOOM) || (maximumZoom !== undefined && zoom > maximumZoom + LIMIT_TOLERANCE_ZOOM)
  }

  protected checkedViewportUnchanged(): boolean {
    const { viewportWidthPixels, viewportHeightPixels } = this.options.camera

    return viewportWidthPixels === this.checkedMatrix[16] && viewportHeightPixels === this.checkedMatrix[17]
  }

  /**
   * Moves the camera back along the straight line from where it was at the last check (inside the zoom limits) to
   * where it is now, to the last point inside them, keeping its orientation. False when the last position was
   * outside too, so there is no point inside to stop at.
   */
  protected cutMoveAtZoomLimit(endZoom: number): boolean {
    const camera = this.options.requireCamera()
    const checked = this.checkedMatrix

    limitStart.set(checked[12]!, checked[13]!, checked[14]!)
    limitEnd.copy(camera.position)
    // On the ellipsoid (no terrain raycast), shifted by the terrain's share at the end: `apply` holds what is left.
    const terrainZoom = endZoom - this.options.readView(false).zoom
    const zoomAt = (amount: number) => {
      camera.position.lerpVectors(limitStart, limitEnd, amount)
      camera.updateMatrixWorld()

      return this.options.readView(false).zoom + terrainZoom
    }

    if (this.outsideZoomLimits(zoomAt(0))) {
      camera.position.copy(limitEnd)
      camera.updateMatrixWorld()

      return false
    }

    let inside = 0
    let outside = 1

    for (let step = 0; step < ZOOM_LIMIT_BISECTION_STEPS; step++) {
      const middle = (inside + outside) / 2

      if (this.outsideZoomLimits(zoomAt(middle))) outside = middle
      else inside = middle
    }

    zoomAt(inside)

    return true
  }

  protected cameraChangedSinceCheck(camera: Camera): boolean {
    const elements = camera.matrixWorld.elements
    const checked = this.checkedMatrix

    for (let index = 0; index < 16; index++) if (elements[index] !== checked[index]) return true

    return !this.checkedViewportUnchanged()
  }

  protected rememberCheckedCamera(camera: Camera): void {
    this.checkedMatrix.set(camera.matrixWorld.elements)
    this.checkedMatrix[16] = this.options.camera.viewportWidthPixels
    this.checkedMatrix[17] = this.options.camera.viewportHeightPixels
    this.checked = true
  }
}
