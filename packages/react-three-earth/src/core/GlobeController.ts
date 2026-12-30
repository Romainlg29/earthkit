import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Quaternion, Vector2, Vector3, type PerspectiveCamera } from 'three'

import { toCartesian } from './camera.js'
import { PointerCameraController, WHEEL_SCALE_PER_PIXEL, type DragStep } from './PointerCameraController.js'
import type { Terrain } from './Terrain.js'
import { applyTwoFingerTilt, applyTwoFingerTransformOnGlobe, getScreenRay, type TwoFingerFrame, type TwoFingerTilt } from './TouchGestures.js'
import {
  angularVelocityOf,
  dragGlobe,
  EARTH_RADIUS_METERS,
  fitGlobeClippingPlanes,
  globeFillDistanceMeters,
  intersectSphereOrHorizon,
  keepAboveGround,
  levelCamera,
  maximumGlobeDistanceMeters,
  riseAroundPoint,
  spinAboutCenter,
  zoomOutFromCenter,
  zoomTowardsOnGlobe,
} from './globe/globeMotion.js'
import { intersectEllipsoid } from './projection.js'

/** Above this height a zoom out moves away from the Earth's centre rather than around the point under the pointer. */
const ZOOM_OUT_AROUND_POINT_MAXIMUM_HEIGHT_METERS = 600_000

const pointerDirection = new Vector3()
const gesturePivot = new Vector3()
const gestureUp = new Vector3()
const gestureTilt: TwoFingerTilt = { pivot: gesturePivot, up: gestureUp, maximumTiltRadians: 0 }
const screenCenter = new Vector2(0, 0)
const zoomPoint = new Vector3()
// 3d-tiles-renderer's `getPositionToCartographic` writes the fields `lat`, `lon` and `height`
const cartographic = { ['lat']: 0, lon: 0, height: 0 }
const appliedTurn = new Quaternion()
const frameVelocity = new Vector3()

/**
 * The default controller on the globe: a drag turns the globe under the pointer, the wheel zooms to the pointer, and a
 * double click or tap zooms in. A zoom out near the ground keeps heading and pitch; far out it moves away from the centre.
 * The right button (or Ctrl, or Shift without box zoom) turns the view about the point under the pointer: across turns the
 * heading, up and down tilts, within `maximumTiltRadians`. Two fingers pan, pinch, twist and tilt. With `damping`, a drag
 * let go while moving goes on, slowing by `dampingFactor`. The camera stays above the terrain; near and far follow it.
 *
 * @example
 * ```ts
 * import { EarthViewControls, GlobeController, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * const controls = new EarthViewControls(earth, { globe: new GlobeController(earth) })
 * ```
 */
export class GlobeController extends PointerCameraController {
  /** Steepest tilt away from looking straight down, in radians, for the mouse, keyboard and two-finger tilts. Default: 80°. */
  maximumTiltRadians = MathUtils.degToRad(80)

  /** The last terrain height read under the camera, with what it was read for, so a still camera reads nothing. */
  protected groundHeightMeters: number | null = null
  protected groundLongitudeRadians = Number.NaN
  protected groundLatitudeRadians = Number.NaN
  protected groundTilesVersion = -1
  protected groundTerrain: unknown = null

  /**
   * The point under the pointer: on the `pickableObjects`, the loaded terrain, or the ellipsoid where none is loaded.
   * Null on the sky.
   */
  protected pointUnder(clientX: number, clientY: number, target: Vector3): Vector3 | null {
    const element = this.element

    if (element === null || !this.earth.camera.ready) return null

    if (this.pickObject(clientX, clientY, target) !== null) return target

    const rect = element.getBoundingClientRect()
    const position = this.earth.unproject({ xPixels: clientX - rect.left, yPixels: clientY - rect.top })

    return position === null ? null : toCartesian(position, target)
  }

  /** The point a press grabs: the one under it, or on the sky the globe's horizon nearest the pointer. */
  protected grabPoint(clientX: number, clientY: number, target: Vector3): Vector3 | null {
    if (this.element === null) return null

    return this.pointUnder(clientX, clientY, target) ?? intersectSphereOrHorizon(this.screenRay(clientX, clientY), WGS84_ELLIPSOID.radius.x, target)
  }

  protected groundUpAt(point: Vector3, target: Vector3): Vector3 {
    return WGS84_ELLIPSOID.getPositionToNormal(point, target)
  }

  /** Turns the globe about its centre to bring the point back under the pointer; its velocity is an angular one. */
  protected drag(camera: PerspectiveCamera, { point, ray, travelSeconds, smoothing }: Readonly<DragStep>): void {
    dragGlobe(camera, point, ray, appliedTurn)
    if (travelSeconds > 0) this.panVelocity.lerp(angularVelocityOf(appliedTurn, travelSeconds, frameVelocity), smoothing)
  }

  protected stepPanFling(camera: PerspectiveCamera, deltaSeconds: number): void {
    spinAboutCenter(camera, this.panVelocity, deltaSeconds)
  }

  protected settle(camera: PerspectiveCamera, moved: boolean): void {
    if (moved) levelCamera(camera)

    this.keepAboveTerrain(camera)
    fitGlobeClippingPlanes(camera)
  }

  applyTwoFingerGesture(gesture: TwoFingerFrame): void {
    const camera = this.camera as PerspectiveCamera | null

    if (camera === null || !camera.isPerspectiveCamera) return

    this.stopMotion()
    if (gesture.mode === 'transform') {
      const maximumHeightMeters = Math.max(maximumGlobeDistanceMeters(camera) - WGS84_ELLIPSOID.radius.x, this.minimumHeightMeters)

      applyTwoFingerTransformOnGlobe(camera, gesture, { minimumHeightMeters: this.minimumHeightMeters, maximumHeightMeters })

      return
    }

    if (intersectEllipsoid(getScreenRay(camera, screenCenter), gesturePivot) === null) return

    WGS84_ELLIPSOID.getPositionToNormal(gesturePivot, gestureUp)
    this.updateTiltRange()
    gestureTilt.maximumTiltRadians = this.rangeMaximumTiltRadians
    applyTwoFingerTilt(camera, gesture, gestureTilt)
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

      if (point !== null) zoomTowardsOnGlobe(camera, point, share, this.minimumHeightMeters)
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

  /** Lifts the camera above the terrain and the tilesets under it. */
  protected keepAboveTerrain(camera: PerspectiveCamera): void {
    const { terrain, tilesets } = this.earth

    if ((terrain ?? null) === null && (tilesets?.size ?? 0) === 0) return

    WGS84_ELLIPSOID.getPositionToCartographic(camera.position, cartographic)
    this.readGroundHeight(terrain ?? null)
    // Read at every settle: it keeps its last answer itself, and none is needed high above the tops.
    const topMeters = tilesets?.sampleElevation(cartographic.lon, cartographic.lat, cartographic.height - this.minimumHeightMeters) ?? null

    if (topMeters !== null) keepAboveGround(camera, topMeters, this.minimumHeightMeters)

    // No tile loaded under the camera: nothing to stay above yet.
    if (this.groundHeightMeters !== null) keepAboveGround(camera, this.groundHeightMeters, this.minimumHeightMeters)
  }

  /** The terrain's height under `cartographic`: read again only when that moved or the visible tiles changed. */
  protected readGroundHeight(terrain: Terrain | null): void {
    const tilesVersion = terrain?.visibleTilesVersion ?? 0
    const moved = cartographic.lon !== this.groundLongitudeRadians || cartographic.lat !== this.groundLatitudeRadians

    if (!moved && terrain === this.groundTerrain && tilesVersion === this.groundTilesVersion) return

    this.groundTerrain = terrain
    this.groundHeightMeters = terrain?.sampleElevation(cartographic.lon, cartographic.lat) ?? null
    this.groundLongitudeRadians = cartographic.lon
    this.groundLatitudeRadians = cartographic.lat
    this.groundTilesVersion = tilesVersion
  }
}
