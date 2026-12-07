// Pivot material adapted from takram three-geospatial (MIT, (c) 2024 Shota Matsuda), storybook-webgpu at b012ad06,
// itself ported from 3DTilesRendererJS's PivotPointMesh (Apache-2.0).
import { EnvironmentControls, GlobeControls, WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Group, MathUtils, Plane, Quaternion, Ray, Sphere, Vector2, Vector3, type Camera, type Material, type Mesh } from 'three'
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
import { mercatorScaleFactor } from '../view/webMercator.js'
import type { Earth } from './Earth.js'
import { BoxZoom } from './BoxZoom.js'
import { CooperativeGestures } from './CooperativeGestures.js'
import { KeyboardControls } from './KeyboardControls.js'
import {
  applyTwoFingerTilt,
  applyTwoFingerTransformOnGlobe,
  applyTwoFingerTransformOnPlane,
  getScreenRay,
  TouchGestures,
  type TwoFingerFrame,
} from './TouchGestures.js'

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

/** A press that moves less than this is a tap or a click (the controls enter their drag state on the press itself). */
const DRAG_TOLERANCE_PIXELS = 3

/** True while the controls drag the map (a mouse or one-finger pan). */
function isDragState(controls: object): boolean {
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
   * it. `EarthViewControls` sets it from the loaded tiles. Default: 0.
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

const cameraFlat = new Vector3()
const screenCenter = new Vector2(0, 0)
const gesturePlane = new Plane()
const gesturePivot = new Vector3()
const gestureUp = new Vector3()

/** Stops the controls' fling and spin, which a two-finger gesture replaces (internals, pinned to 0.5.x). */
function stopInertia(controls: object): void {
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

/**
 * Hands the camera between `EarthControls` on the globe and `FlatMapControls` on the flat map, following
 * `earth.view`: input goes to the controls of the view shown, and is ignored while the view morphs. User
 * input stops a running camera animation. This is what `<EarthControls>` uses; vanilla apps call `update`
 * once per frame, before `earth.update`.
 */
export class EarthViewControls {
  readonly globe = new EarthControls()
  readonly flatMap = new FlatMapControls()
  /** Two-finger touch gestures (pan, pinch, twist and tilt together), like Apple Maps. */
  readonly touchGestures = new TouchGestures()
  /** Arrows, `+` / `-` and `Shift` + arrows while the map has focus, like MapLibre. */
  readonly keyboard: KeyboardControls
  /** `Shift` + drag zooms to the box drawn, like MapLibre. */
  readonly boxZoom: BoxZoom
  /** For a map inside a scrolling page: `Ctrl` + wheel and two fingers move the map. Off by default. */
  readonly cooperativeGestures = new CooperativeGestures()
  /** Steepest tilt a two-finger drag or `Shift` + up reaches on the globe, in radians. Default: 80°. */
  maximumGlobeTiltRadians = MathUtils.degToRad(80)
  /** The globe controls' own tilt range, saved while the camera's tilt limits narrow it; null while they do not. */
  protected savedGlobeTilt: { minimumRadians: number; maximumRadians: number } | null = null
  /** The flat map controls' own least tilt, saved while the camera's tilt limits raise it; null while they do not. */
  protected savedFlatMapMinimumTiltRadians: number | null = null
  protected mapLabel = 'Map'
  protected doubleClickZoomEnabled = true
  protected domElement: HTMLElement | null = null
  /** Where the last press on the map started, in client pixels: a drag farther than a tap from it ends a follow. */
  protected pressPosition: { xPixels: number; yPixels: number } | null = null
  /** The element's accessibility attributes before `attach`, put back by `detach`. */
  protected savedAttributes = new Map<string, string | null>()

  constructor(protected readonly earth: Earth) {
    this.globe.setScene(earth)
    this.keyboard = new KeyboardControls(earth)
    this.boxZoom = new BoxZoom(earth)
    // User input takes over from a running camera animation (`earth.camera.flyTo` and the rest) and an orbit; a
    // follow keeps going until a drag pans the map (`update`).
    const stopAnimation = () => earth.camera.handleUserInput()
    this.globe.addEventListener('start', stopAnimation)
    this.flatMap.addEventListener('start', stopAnimation)
    this.touchGestures.onStart = () => {
      stopAnimation()
      // A second finger makes the press a pinch, which belongs to the map. The gestures hide that finger from
      // later window listeners, so they end a plugin's press here, before the first finger's lift reaches it.
      earth.interactions.cancelTouch()
    }
    // A key press replaces the fling of the last drag (the press starts its own animation).
    this.keyboard.onStart = () => {
      stopInertia(this.globe)
      stopInertia(this.flatMap)
    }
  }

  setCamera(camera: Camera): void {
    this.globe.setCamera(camera)
    this.flatMap.setCamera(camera)
  }

  /**
   * Listens to the element's mouse, touch and keyboard input, and makes it the map for assistive technology:
   * in the tab order (`tabindex="0"`), `role="region"`, named by `label`.
   */
  attach(domElement: HTMLElement): void {
    if (this.domElement !== null) this.detach()
    this.domElement = domElement
    this.describe(domElement)
    domElement.addEventListener('pointerdown', this.handlePointerDown, { capture: true })
    // On the window, as the controls follow a drag that leaves the element.
    window.addEventListener('pointermove', this.handlePointerMove)
    window.addEventListener('pointerup', this.handlePointerUp)
    // First, so the gestures see each touch before the controls do.
    this.touchGestures.attach(domElement)
    this.globe.attach(domElement)
    this.flatMap.attach(domElement)
    this.keyboard.attach(domElement)
    // Their capture listeners on the element run before the pointer controls' own, whatever the order. Cooperative
    // gestures come last, to set `touch-action` over the pointer controls' 'none'.
    this.boxZoom.attach(domElement)
    this.cooperativeGestures.attach(domElement)
  }

  detach(): void {
    if (this.domElement !== null) {
      this.domElement.removeEventListener('pointerdown', this.handlePointerDown, { capture: true })
      window.removeEventListener('pointermove', this.handlePointerMove)
      window.removeEventListener('pointerup', this.handlePointerUp)
    }
    this.pressPosition = null
    this.touchGestures.detach()
    this.globe.detach()
    this.flatMap.detach()
    this.keyboard.detach()
    this.boxZoom.detach()
    this.cooperativeGestures.detach()
    const domElement = this.domElement
    this.domElement = null
    if (domElement === null) return
    for (const [name, value] of this.savedAttributes) {
      if (value === null) domElement.removeAttribute(name)
      else domElement.setAttribute(name, value)
    }
    this.savedAttributes.clear()
  }

  protected readonly handlePointerDown = (event: { clientX: number; clientY: number }): void => {
    this.pressPosition = { xPixels: event.clientX, yPixels: event.clientY }
  }

  /** A mouse or one-finger drag that pans the map ends a follow; a tap, a double tap, a zoom or a turn does not. */
  protected readonly handlePointerMove = (event: { clientX: number; clientY: number }): void => {
    const press = this.pressPosition
    if (press === null || this.earth.camera.trackingMode !== 'follow') return
    if (!isDragState(this.globe) && !isDragState(this.flatMap)) return
    if (Math.hypot(event.clientX - press.xPixels, event.clientY - press.yPixels) <= DRAG_TOLERANCE_PIXELS) return
    this.pressPosition = null
    this.earth.camera.handleUserInput('pan')
  }

  protected readonly handlePointerUp = (): void => {
    this.pressPosition = null
  }

  /**
   * What screen readers call the map: the `aria-label` of the element the controls attach to (with
   * `role="region"`). Default: "Map". Changing it while attached renames the map without detaching, so focus and
   * gestures in progress are kept.
   */
  get label(): string {
    return this.mapLabel
  }

  set label(value: string) {
    this.mapLabel = value
    this.domElement?.setAttribute('aria-label', value)
  }

  /** Sets the map's accessibility attributes, keeping the element's own values to put back on `detach`. */
  protected describe(domElement: HTMLElement): void {
    const attributes: Record<string, string> = { tabindex: '0', role: 'region', 'aria-label': this.mapLabel }
    for (const [name, value] of Object.entries(attributes)) {
      // An app's own `tabindex` (for example -1, to keep the map out of the tab order) wins
      if (name === 'tabindex' && domElement.hasAttribute('tabindex')) continue
      this.savedAttributes.set(name, domElement.getAttribute(name))
      domElement.setAttribute(name, value)
    }
  }

  set enableDamping(value: boolean) {
    this.globe.enableDamping = value
    this.flatMap.enableDamping = value
  }

  /**
   * Double-click or double-tap zooms in on that point. Default: true. Off anyway while a tool holds it
   * (`earth.interactions.holdDoubleClickZoom`).
   */
  set doubleClickZoom(value: boolean) {
    this.doubleClickZoomEnabled = value
    const allowed = value && this.earth.interactions.doubleClickZoomAllowed
    this.globe.enableDoubleTapZoom = allowed
    this.flatMap.enableDoubleTapZoom = allowed
  }

  get doubleClickZoom(): boolean {
    return this.doubleClickZoomEnabled
  }

  update(deltaSeconds?: number): void {
    const { earth, globe, flatMap } = this
    const view = earth.view
    const onGlobe = view.mode === '3d' && !view.transitioning
    const onFlatMap = view.mode === '2d' && !view.transitioning
    globe.enabled = onGlobe
    flatMap.enabled = onFlatMap
    const doubleClickZoom = this.doubleClickZoomEnabled && earth.interactions.doubleClickZoomAllowed
    globe.enableDoubleTapZoom = doubleClickZoom
    flatMap.enableDoubleTapZoom = doubleClickZoom
    this.touchGestures.tiltEnabled = onGlobe || flatMap.maximumTiltRadians > 0
    // The camera's tilt limit, when tighter, stops a key press or a two-finger tilt there too.
    const { minimumTiltDegrees = 0, maximumTiltDegrees = 90 } = earth.camera.getLimits()
    const ownTiltDegrees = MathUtils.radToDeg(onFlatMap ? flatMap.maximumTiltRadians : this.maximumGlobeTiltRadians)
    this.keyboard.maximumTiltDegrees = Math.max(minimumTiltDegrees, Math.min(maximumTiltDegrees, ownTiltDegrees))
    // Taken every frame, so finger travel during a view transition is dropped rather than applied after it.
    const frame = this.touchGestures.takeFrame()
    const gesture = onGlobe || onFlatMap ? frame : null
    if (onGlobe) {
      const tiles = earth.terrain?.tiles
      if (tiles !== undefined && globe.ellipsoidGroup !== tiles.group) globe.setEllipsoid(tiles.ellipsoid, tiles.group)
      this.fitTiltToLimits()
      if (gesture !== null) this.applyGlobeGesture(gesture)
      globe.update(deltaSeconds)
    } else if (onFlatMap) {
      flatMap.followView(view)
      flatMap.terrainHeightMeters = this.findTerrainHeightUnderCamera()
      this.fitTiltToLimits()
      if (gesture !== null) this.applyFlatMapGesture(gesture)
      flatMap.update(deltaSeconds)
    } else {
      // Mid-morph, keep the whole map and globe between the clipping planes.
      const camera = globe.camera as (Camera & { near: number; far: number }) | null
      if (camera !== null && 'near' in camera) fitClippingPlanes(camera, camera.position.distanceTo(view.anchorPosition))
    }
  }

  /**
   * Narrows the controls' tilt range (their `minAltitude` / `maxAltitude`, in radians from looking straight down) to the
   * camera's tilt limits (`earth.camera.setLimits`), so a rotating drag stops at a limit around its own pivot instead
   * of `earth.update` pulling the camera back around the centre of the screen.
   */
  protected fitTiltToLimits(): void {
    const { earth, globe, flatMap } = this
    const { minimumTiltDegrees, maximumTiltDegrees } = earth.camera.getLimits()
    const limited = minimumTiltDegrees !== undefined || maximumTiltDegrees !== undefined
    if (earth.view.mode === '2d') {
      // `followView` set the map's own steepest tilt this frame; the limits narrow the range, and win when the two
      // do not overlap.
      if (minimumTiltDegrees === undefined) {
        if (this.savedFlatMapMinimumTiltRadians !== null) flatMap.minAltitude = this.savedFlatMapMinimumTiltRadians
        this.savedFlatMapMinimumTiltRadians = null
      } else {
        const own = (this.savedFlatMapMinimumTiltRadians ??= flatMap.minAltitude)
        flatMap.minAltitude = Math.max(own, MathUtils.degToRad(minimumTiltDegrees))
      }
      if (maximumTiltDegrees !== undefined) flatMap.maxAltitude = Math.min(flatMap.maxAltitude, MathUtils.degToRad(maximumTiltDegrees))
      if (flatMap.maxAltitude < flatMap.minAltitude) flatMap.maxAltitude = flatMap.minAltitude
      return
    }
    if (!limited) {
      // Back to the app's own range, once, when the limits go.
      const saved = this.savedGlobeTilt
      if (saved === null) return
      globe.minAltitude = saved.minimumRadians
      globe.maxAltitude = saved.maximumRadians
      this.savedGlobeTilt = null
      return
    }
    const saved = (this.savedGlobeTilt ??= { minimumRadians: globe.minAltitude, maximumRadians: globe.maxAltitude })
    globe.minAltitude = minimumTiltDegrees === undefined ? saved.minimumRadians : Math.max(saved.minimumRadians, MathUtils.degToRad(minimumTiltDegrees))
    globe.maxAltitude = maximumTiltDegrees === undefined ? saved.maximumRadians : Math.min(saved.maximumRadians, MathUtils.degToRad(maximumTiltDegrees))
    if (globe.maxAltitude < globe.minAltitude) globe.maxAltitude = globe.minAltitude
  }

  protected applyGlobeGesture(gesture: TwoFingerFrame): void {
    const camera = this.globe.camera
    if (camera === null) return
    stopInertia(this.globe)
    // GlobeControls caps zoom out at a distance from the Earth's centre that keeps the globe in view.
    const globe = this.globe as unknown as { _getMaxPerspectiveDistance?: () => number }
    const perspective = (camera as Camera & { isPerspectiveCamera?: boolean }).isPerspectiveCamera === true
    const maximumDistanceMeters = perspective ? (globe._getMaxPerspectiveDistance?.() ?? Infinity) : Infinity
    const maximumHeightMeters = Math.max(maximumDistanceMeters - WGS84_ELLIPSOID.radius.x, this.globe.minDistance)
    if (gesture.mode === 'transform') {
      applyTwoFingerTransformOnGlobe(camera, gesture, { minimumHeightMeters: this.globe.minDistance, maximumHeightMeters })
      return
    }
    if (WGS84_ELLIPSOID.intersectRay(getScreenRay(camera, screenCenter), gesturePivot) === null) return
    WGS84_ELLIPSOID.getPositionToNormal(gesturePivot, gestureUp)
    const tiltLimitDegrees = this.earth.camera.getLimits().maximumTiltDegrees ?? 90
    applyTwoFingerTilt(camera, gesture, gesturePivot, gestureUp, Math.min(this.maximumGlobeTiltRadians, MathUtils.degToRad(tiltLimitDegrees)))
  }

  protected applyFlatMapGesture(gesture: TwoFingerFrame): void {
    const camera = this.flatMap.camera
    if (camera === null) return
    stopInertia(this.flatMap)
    const view = this.earth.view
    gesturePlane.setFromNormalAndCoplanarPoint(view.anchorUp, view.anchorPosition)
    if (gesture.mode === 'transform') {
      applyTwoFingerTransformOnPlane(camera, gesturePlane, gesture, {
        minimumHeightMeters: this.flatMap.terrainHeightMeters + this.flatMap.minDistance,
        maximumHeightMeters: view.maximumFlatCameraHeightMeters(camera),
      })
      return
    }
    if (getScreenRay(camera, screenCenter).intersectPlane(gesturePlane, gesturePivot) === null) return
    applyTwoFingerTilt(camera, gesture, gesturePivot, view.anchorUp, this.flatMap.maximumTiltRadians)
  }

  /** Highest point of the visible tiles under the camera, from their regions, in map metres. */
  protected findTerrainHeightUnderCamera(): number {
    const view = this.earth.view
    const camera = this.flatMap.camera
    const tiles = this.earth.terrain?.tiles
    if (camera === null || tiles === undefined) return 0
    const geodetic = view.flatToGeodetic(cameraFlat.copy(camera.position).applyMatrix4(view.earthToFlat))
    const longitudeRadians = MathUtils.euclideanModulo(geodetic.longitudeRadians + Math.PI, 2 * Math.PI) - Math.PI
    const latitudeRadians = geodetic.latitudeRadians
    let highest = 0
    for (const tile of tiles.visibleTiles as Set<{ boundingVolume?: { region?: number[] } }>) {
      const region = tile.boundingVolume?.region
      if (region === undefined) continue
      const [west, south, east, north, , maximumHeight] = region as [number, number, number, number, number, number]
      if (longitudeRadians < west || longitudeRadians > east || latitudeRadians < south || latitudeRadians > north) continue
      highest = Math.max(highest, maximumHeight)
    }
    // The ground as drawn: exaggerated (raw tile regions hold the data's heights).
    return highest * (this.earth.terrain?.exaggeration ?? 1) * mercatorScaleFactor(latitudeRadians) * view.scale
  }

  dispose(): void {
    this.detach()
    this.globe.dispose()
    this.flatMap.dispose()
  }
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
