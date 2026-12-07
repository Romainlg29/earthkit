// Pivot material adapted from takram three-geospatial (MIT, (c) 2024 Shota Matsuda), storybook-webgpu at b012ad06,
// itself ported from 3DTilesRendererJS's PivotPointMesh (Apache-2.0).
import { EnvironmentControls, GlobeControls } from '3d-tiles-renderer'
import { Group, Quaternion, Ray, Sphere, Vector2, Vector3, type Camera, type Material, type Mesh } from 'three'
import {
  cameraProjectionMatrix,
  Fn,
  fwidth,
  modelViewMatrix,
  positionGeometry,
  screenDPR,
  screenSize,
  smoothstep,
  uniform,
  uv,
  vec4,
} from 'three/tsl'
import { NodeMaterial } from 'three/webgpu'

import type { ViewMorph } from '../view/ViewMorph.js'

function createPivotMaterial(): Material {
  const size = uniform(15).mul(screenDPR)
  const thickness = uniform(2).mul(screenDPR)
  const opacity = uniform(0.5)

  const material = new NodeMaterial()
  material.depthWrite = false
  material.depthTest = false
  material.transparent = true

  material.vertexNode = Fn(() => {
    const aspect = screenSize.x.div(screenSize.y)
    const offset = uv().mul(2).sub(1).toVar()
    offset.y.mulAssign(aspect)
    const screenPoint = cameraProjectionMatrix.mul(modelViewMatrix).mul(vec4(positionGeometry, 1)).toVar()
    screenPoint.xy.addAssign(offset.mul(size.add(thickness)).mul(screenPoint.w).div(screenSize.x))
    return screenPoint
  })()

  material.outputNode = Fn(() => {
    const halfThickness = thickness.mul(0.5)
    const planeDimension = size.add(thickness)
    const ringOffset = planeDimension.sub(halfThickness).sub(2).div(planeDimension)
    const texelThickness = halfThickness.div(planeDimension)
    const distance = uv().mul(2).sub(1).length().sub(ringOffset).abs()
    const width = fwidth(distance).mul(0.5)
    const alpha = smoothstep(texelThickness.sub(width), texelThickness.add(width), distance)
    return vec4(1, 1, 1, opacity.mul(alpha.oneMinus()))
  })()

  return material
}

/**
 * 3DTilesRenderer's `GlobeControls` (orbit, pan, zoom to cursor, near/far planes fitted to the globe),
 * with its pivot marker drawn by a node material so it shows on `WebGPURenderer`.
 */
export class EarthControls extends GlobeControls {
  constructor(...args: ConstructorParameters<typeof GlobeControls>) {
    super(...args)
    replacePivotMaterial(this)
  }

  /**
   * Zooms out near the ground without turning the camera. `GlobeControls` (0.5.x) tilts the camera towards the Earth's
   * centre on each zoom-out step, more the more the camera is tilted and the farther the point under the pointer is,
   * so a few wheel steps out over a tilted view flatten its pitch and shift the view. Here a zoom-out step raises the
   * camera, so its height above the point under the pointer grows by the share a zoom-in step takes, then turns it
   * around the Earth's centre to put that point back under the pointer: heading and pitch hold, relative to the ground.
   * Above 600 km, and zooming out from the whole globe, the zoom is `GlobeControls`' own, whose tilt keeps the shrinking
   * globe in view (internals, pinned to 0.5.x).
   */
  protected _updateZoom(): void {
    const internals = this as unknown as GlobeZoomInternals
    const camera = this.camera as (Camera & { isPerspectiveCamera?: boolean }) | null
    // High up, GlobeControls' tilt towards the centre is what keeps the globe in view as it shrinks.
    if (camera === null || camera.isPerspectiveCamera !== true || internals.zoomDelta >= 0 || !internals._isNearControls() || this.cameraHeightMeters(camera) > OWN_ZOOM_OUT_MAXIMUM_HEIGHT_METERS) {
      globeUpdateZoom.call(this)
      return
    }
    const zoomDelta = internals.zoomDelta
    internals.zoomDelta = 0
    // What `GlobeControls._updateZoom` does first: drop the fling and the drag's rotation baseline.
    internals.rotationInertia.set(0, 0)
    internals.dragInertia.set(0, 0, 0)
    internals.globeInertia.identity()
    internals.globeInertiaFactor = 0
    internals._dragBaselineSet = false
    if (!internals.pointerTracker.getLatestPoint(zoomPointer)) return

    // From the pointer now: a direction set earlier (the last frame's) may be stale.
    internals.zoomDirectionSet = false
    internals._updateZoomDirection()
    // At most doubling the height in one frame (a flood of wheel events, a page-mode wheel)
    const share = Math.min(-zoomDelta * this.zoomSpeed * ZOOM_DELTA_SCALAR, 1)
    zoomCenter.setFromMatrixPosition(this.ellipsoidFrame)
    this.getUpDirection(camera.position, zoomUp)
    const cameraRadius = camera.position.distanceTo(zoomCenter)
    if (!(internals.zoomPointSet || internals._updateZoomPoint())) {
      // Nothing under the pointer (the sky): straight up, by the same share of the height above the ellipsoid.
      camera.position.addScaledVector(zoomUp, this.cameraHeightMeters(camera) * share)
      this.endZoomOutStep()
      return
    }
    const point = internals.zoomPoint
    const pointRadius = point.distanceTo(zoomCenter)
    // Up, so the height above the point grows by the share. Not less than a share of the distance to the point: a point
    // as high as the camera (a mountainside, a ray near the horizon) would otherwise hold the camera where it is.
    const rise = Math.max(cameraRadius - pointRadius, camera.position.distanceTo(point) * MINIMUM_RISE_SHARE_OF_DISTANCE)
    camera.position.addScaledVector(zoomUp, rise * share)
    // ...then where the pointer's ray (unchanged: the camera did not turn) meets the sphere through the point, turned
    // onto the point around the Earth's centre, which keeps the camera's height and its angles to the ground. A ray
    // close to the horizon can pass above that sphere once raised: the point then slips from the pointer, and the step
    // is a straight rise.
    zoomRay.set(zoomTarget2.copy(camera.position).sub(zoomCenter), internals.zoomDirection)
    zoomSphere.radius = pointRadius
    if (zoomRay.intersectSphere(zoomSphere, zoomTarget) !== null) {
      zoomTurn.setFromUnitVectors(zoomTarget.normalize(), zoomTarget2.copy(point).sub(zoomCenter).normalize())
      camera.position.sub(zoomCenter).applyQuaternion(zoomTurn).add(zoomCenter)
      camera.quaternion.premultiply(zoomTurn)
    }
    this.endZoomOutStep()
  }

  /** The camera's height above the ellipsoid, in world units (never below 0). */
  protected cameraHeightMeters(camera: Camera): number {
    zoomTarget.copy(camera.position).applyMatrix4(this.ellipsoidFrameInverse)
    return Math.max(this.ellipsoid.getPositionElevation(zoomTarget), 0) * this.ellipsoidFrame.getMaxScaleOnAxis()
  }

  /**
   * After a zoom-out step of `_updateZoom`: the step already keeps the camera's angles to the ground, so the frame update
   * that follows must not turn it again around the zoom point (it does while a zoom direction is set).
   */
  protected endZoomOutStep(): void {
    this.camera!.updateMatrixWorld()
    ;(this as unknown as GlobeZoomInternals).zoomDirectionSet = false
  }
}

/** `EnvironmentControls`' `ZOOM_DELTA_SCALAR` (3d-tiles-renderer 0.5.x does not export it): a zoom step's share per unit. */
const ZOOM_DELTA_SCALAR = 0.0025
/** Above this height a zoom out is `GlobeControls`' own, which turns the camera towards the shrinking globe. */
const OWN_ZOOM_OUT_MAXIMUM_HEIGHT_METERS = 600_000
/** A zoom-out step rises at least by this share of the camera's distance to the point under the pointer, times the step's share. */
const MINIMUM_RISE_SHARE_OF_DISTANCE = 0.25
const zoomPointer = new Vector2()
const zoomCenter = new Vector3()
const zoomUp = new Vector3()
const zoomTarget = new Vector3()
const zoomTarget2 = new Vector3()
const zoomRay = new Ray()
const zoomSphere = new Sphere(new Vector3(), 1)
const zoomTurn = new Quaternion()

/** The members of `GlobeControls` (3d-tiles-renderer 0.5.x) a zoom step reads; none is typed. */
interface GlobeZoomInternals {
  zoomDelta: number
  zoomPoint: Vector3
  zoomPointSet: boolean
  zoomDirection: Vector3
  zoomDirectionSet: boolean
  pointerTracker: { getLatestPoint(target: Vector2): boolean }
  rotationInertia: { set(x: number, y: number): void }
  dragInertia: Vector3
  globeInertia: { identity(): void }
  globeInertiaFactor: number
  _dragBaselineSet: boolean
  _isNearControls(): boolean
  _updateZoomDirection(): void
  _updateZoomPoint(): boolean
}

type ZoomStep = (this: unknown) => void
const globeUpdateZoom = (GlobeControls.prototype as unknown as { _updateZoom: ZoomStep })._updateZoom

/** `EnvironmentControls`' `DRAG` state: 3d-tiles-renderer does not export its state constants (pinned to 0.5.x). */
const DRAG_STATE = 1

/** True while the controls drag the map (a mouse or one-finger pan). */
export function isDragState(controls: object): boolean {
  return (controls as { state?: number }).state === DRAG_STATE
}

function replacePivotMaterial(controls: object): void {
  const pivotMesh = (controls as { pivotMesh: Mesh }).pivotMesh
  ;(pivotMesh.material as Material).dispose()
  pivotMesh.material = createPivotMaterial()
  pivotMesh.onBeforeRender = () => {}
}

/**
 * Pan, zoom and rotate over the flat map (`Earth.setView('2d')`): 3DTilesRenderer's `EnvironmentControls`
 * on the map plane, looking straight down by default. Call `followView` before `update` each frame, so the
 * plane follows the map's anchor. Like `EarthControls`, it fits the camera's near and far planes.
 */
export class FlatMapControls extends EnvironmentControls {

  /** Steepest tilt away from looking straight down, in radians. Default: 0 (a flat 2D map). */
  maximumTiltRadians = 0
  /**
   * Highest terrain under the camera, in map metres above the plane: the camera stays `minDistance` above
   * it. `FlatMapController` sets it from the loaded tiles. Default: 0.
   */
  terrainHeightMeters = 0
  protected view: ViewMorph | null = null

  constructor(camera: Camera | null = null, domElement: HTMLElement | null = null) {
    // The map is not raycast: drags and zooms land on the map plane (the fallback plane).
    super(new Group(), camera as never, domElement as never)
    this.useFallbackPlane = true
    this.minAltitude = 0
    this.minDistance = 10
    replacePivotMaterial(this)
  }

  /** Takes the map plane and its up direction from the view morph. */
  followView(view: ViewMorph): void {
    this.view = view
    this.up.copy(view.anchorUp)
    this.fallbackPlane.setFromNormalAndCoplanarPoint(view.anchorUp, view.anchorPosition)
    this.maxAltitude = this.maximumTiltRadians
  }

  override update(deltaTime?: number): void {
    super.update(deltaTime)
    const camera = this.camera as (Camera & { near: number; far: number; updateProjectionMatrix?: () => void }) | null
    if (camera === null) return
    // Like MapLibre: no zooming out past the map's height, no panning past its poles, and the world
    // repeats east and west (the camera wraps back to the middle copy once the drag ends).
    // Not while dragging or spinning: the grip and rotation pivots are world points that would not follow.
    const internals = this as unknown as { state: number; rotationInertia: { lengthSq(): number } }
    const busy = internals.state !== 0 || internals.rotationInertia.lengthSq() > 0
    this.view?.constrainFlatCamera(camera, { wrap: !busy })
    // The map is not raycast, so keep the camera out of the relief by hand.
    const height = this.fallbackPlane.distanceToPoint(camera.position)
    const lowest = this.terrainHeightMeters + this.minDistance
    if (height < lowest) {
      camera.position.addScaledVector(this.fallbackPlane.normal, lowest - height)
      camera.updateMatrixWorld()
    }
    if ('near' in camera) fitClippingPlanes(camera, Math.max(height, lowest) - this.terrainHeightMeters)
  }
}

/** Stops the controls' fling and spin, which a two-finger gesture replaces (internals, pinned to 0.5.x). */
export function stopInertia(controls: object): void {
  const internals = controls as {
    dragInertia?: Vector3
    rotationInertia?: { set(x: number, y: number): void }
    globeInertia?: { identity(): void }
    globeInertiaFactor?: number
  }
  internals.dragInertia?.set(0, 0, 0)
  internals.rotationInertia?.set(0, 0)
  internals.globeInertia?.identity()
  if (internals.globeInertiaFactor !== undefined) internals.globeInertiaFactor = 0
}

/** Near and far planes for a camera at this height above the map: the whole visible map, with depth to spare. */
export function fitClippingPlanes(camera: Camera & { near: number; far: number; updateProjectionMatrix?: () => void }, heightMeters: number): void {
  const height = Math.max(Math.abs(heightMeters), 1)
  const near = Math.max(0.1, height * 1e-3)
  const far = Math.max(height * 100, 1e8)
  if (camera.near === near && camera.far === far) return
  camera.near = near
  camera.far = far
  camera.updateProjectionMatrix?.()
}
