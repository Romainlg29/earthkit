import { MathUtils, Plane, Vector2, Vector3, type Camera } from 'three'

import { mercatorScaleFactor } from '../view/webMercator.js'
import type { CameraController } from './CameraController.js'
import type { Earth } from './Earth.js'
import { FlatMapControls, isDragState, stopInertia } from './EarthControls.js'
import { applyTwoFingerTilt, applyTwoFingerTransformOnPlane, getScreenRay, type TwoFingerFrame } from './TouchGestures.js'

const cameraFlat = new Vector3()
const screenCenter = new Vector2(0, 0)
const gesturePlane = new Plane()
const gesturePivot = new Vector3()

/**
 * The default controller on the flat map (`earth.setView('2d')`): pan, zoom and rotate on the map plane, looking straight
 * down unless `maximumTiltRadians` allows a tilt. Like MapLibre, no zooming out past the map's height or panning past
 * its poles, and the world repeats east and west. The camera stays above the loaded terrain.
 *
 * Built on 3DTilesRenderer's `EnvironmentControls` for now (`FlatMapControls`); the members here stay as that is replaced.
 */
export class FlatMapController implements CameraController {
  onStart: (() => void) | null = null
  /** The controls underneath (3DTilesRenderer's, going away): not part of the public API. */
  protected readonly controls = new FlatMapControls()
  /** Set when this frame's two-finger gesture already took the view, so `update` does not take it again. */
  protected viewFollowed = false

  constructor(protected readonly earth: Earth) {
    this.controls.addEventListener('start', () => this.onStart?.())
  }

  /** Steepest tilt away from looking straight down, in radians. Default: 0 (a flat 2D map). */
  get maximumTiltRadians(): number {
    return this.controls.maximumTiltRadians
  }

  set maximumTiltRadians(value: number) {
    this.controls.maximumTiltRadians = value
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

  /** Lowest the camera goes above the terrain, in map metres. Default: 10. */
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
    if (!this.viewFollowed) this.followView()
    this.viewFollowed = false
    this.controls.update(deltaSeconds)
  }

  /** Takes the map plane, its tilt range and the terrain under the camera for this frame. */
  protected followView(): void {
    const controls = this.controls
    controls.followView(this.earth.view)
    controls.terrainHeightMeters = this.findTerrainHeightUnderCamera()
    // `followView` set the map's own steepest tilt; the camera's tilt limits narrow the range, and win when the two do
    // not overlap.
    const { minimumTiltDegrees, maximumTiltDegrees } = this.earth.camera.getLimits()
    controls.minAltitude = minimumTiltDegrees === undefined ? 0 : Math.max(0, MathUtils.degToRad(minimumTiltDegrees))
    if (maximumTiltDegrees !== undefined) controls.maxAltitude = Math.min(controls.maxAltitude, MathUtils.degToRad(maximumTiltDegrees))
    if (controls.maxAltitude < controls.minAltitude) controls.maxAltitude = controls.minAltitude
  }

  applyTwoFingerGesture(gesture: TwoFingerFrame): void {
    const controls = this.controls
    const camera = controls.camera
    if (camera === null) return
    this.followView()
    this.viewFollowed = true
    stopInertia(controls)
    const view = this.earth.view
    gesturePlane.setFromNormalAndCoplanarPoint(view.anchorUp, view.anchorPosition)
    if (gesture.mode === 'transform') {
      applyTwoFingerTransformOnPlane(camera, gesturePlane, gesture, {
        minimumHeightMeters: controls.terrainHeightMeters + controls.minDistance,
        maximumHeightMeters: view.maximumFlatCameraHeightMeters(camera),
      })
      return
    }
    if (getScreenRay(camera, screenCenter).intersectPlane(gesturePlane, gesturePivot) === null) return
    applyTwoFingerTilt(camera, gesture, gesturePivot, view.anchorUp, controls.maximumTiltRadians)
  }

  /** Highest point of the visible tiles under the camera, from their regions, in map metres. */
  protected findTerrainHeightUnderCamera(): number {
    const view = this.earth.view
    const camera = this.controls.camera
    const terrain = this.earth.terrain
    const tiles = terrain?.tiles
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
    return highest * (terrain?.exaggeration ?? 1) * mercatorScaleFactor(latitudeRadians) * view.scale
  }

  dispose(): void {
    this.controls.dispose()
  }
}
