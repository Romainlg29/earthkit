import { MathUtils, Plane, Vector2, Vector3, type Camera, type PerspectiveCamera } from 'three'

import { mercatorScaleFactor, mercatorXToLongitude, mercatorYToLatitude, wrapMercatorXNear } from '../view/webMercator.js'
import { zoomTowards } from './globe/globeMotion.js'
import type { Earth } from './Earth.js'
import { PointerCameraController, WHEEL_SCALE_PER_PIXEL, type DragStep } from './PointerCameraController.js'
import { applyTwoFingerTilt, applyTwoFingerTransformOnPlane, getScreenRay, type TwoFingerFrame, type TwoFingerTilt } from './TouchGestures.js'

const cameraFlat = new Vector3()
const screenCenter = new Vector2(0, 0)
const gesturePivot = new Vector3()
const gestureTilt: TwoFingerTilt = { pivot: gesturePivot, up: gesturePivot, maximumTiltRadians: 0 }
const dragPlane = new Plane()
const hit = new Vector3()
const offset = new Vector3()
const forward = new Vector3()
const zoomPoint = new Vector3()
const planeHit = new Vector3()
const pointFlat = new Vector3()
/** A drag step moves the camera at most this many times its height: a ray near the horizon meets the map very far off. */
const MAXIMUM_DRAG_STEP_PER_HEIGHT = 10

/**
 * The default controller on the flat map (`earth.setView('2d')`): the same input as on the globe (`PointerCameraController`) on the map plane. A drag slides the map under the pointer,
 * the wheel and a double click zoom to the pointer, and the right button (or Ctrl, or Shift without box zoom, with the left) turns the view about
 * the point under the pointer, looking straight down unless `maximumTiltRadians` allows a tilt. Like MapLibre, no
 * zooming out past the map's height or panning past its poles, and the world repeats east and west. The camera stays
 * above the loaded terrain, and the near and far planes follow its height.
 *
 * @example
 * ```ts
 * import { EarthViewControls, FlatMapController, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * const controls = new EarthViewControls(earth, { flatMap: new FlatMapController(earth) })
 * ```
 */
export class FlatMapController extends PointerCameraController {
  /** Steepest tilt away from looking straight down, in radians. Default: 0 (a flat 2D map). */
  maximumTiltRadians = 0

  /** The map plane for this frame, from the view's anchor. */
  protected readonly plane = new Plane()
  /** Highest ground under the camera, in map metres above the plane: the terrain's or a tileset's. */
  protected terrainHeightMeters = 0
  /** Highest terrain under the camera, in the same metres, with what it was worked out for. */
  protected highestTerrainMeters = 0
  protected terrainCameraX = Number.NaN
  protected terrainCameraY = Number.NaN
  protected terrainTilesVersion = -1
  protected terrainSource: unknown = null

  protected override beginFrame(camera: PerspectiveCamera): void {
    const view = this.earth.view

    this.plane.setFromNormalAndCoplanarPoint(view.anchorUp, view.anchorPosition)
    this.updateTerrainHeight(camera)
  }

  /**
   * The point under the pointer: on the `pickableObjects`, the loaded terrain as drawn, or where the pointer's ray meets
   * the map plane where none is loaded. Null on the sky above a tilted map.
   */
  protected pointUnder(clientX: number, clientY: number, target: Vector3): Vector3 | null {
    const element = this.element

    if (element === null || this.camera === null) return null

    if (this.pickObject(clientX, clientY, target) !== null) return target

    const onPlane = this.screenRay(clientX, clientY).intersectPlane(this.plane, planeHit)

    if (this.earth.camera.ready) {
      const rect = element.getBoundingClientRect()
      const position = this.earth.unproject({ xPixels: clientX - rect.left, yPixels: clientY - rect.top })

      if (position !== null) {
        const view = this.earth.view

        view.geodeticToFlat(MathUtils.degToRad(position[0]), MathUtils.degToRad(position[1]), position[2], pointFlat)
        // The copy of the world under the pointer, not the one nearest the camera: far out, the screen spans several.
        const reference = cameraFlat.copy(onPlane ?? this.camera.position).applyMatrix4(view.earthToFlat).x

        pointFlat.x = wrapMercatorXNear(pointFlat.x, reference)

        return target.copy(pointFlat).applyMatrix4(view.flatToEarth)
      }
    }

    return onPlane === null ? null : target.copy(onPlane)
  }

  /** The point under the pointer: a press on the sky above a tilted map grabs nothing. */
  protected grabPoint(clientX: number, clientY: number, target: Vector3): Vector3 | null {
    return this.pointUnder(clientX, clientY, target)
  }

  protected groundUpAt(_point: Vector3, target: Vector3): Vector3 {
    return target.copy(this.plane.normal)
  }

  /** Slides the camera along the map so the point is back under the pointer; its velocity is in metres per second. */
  protected drag(camera: PerspectiveCamera, { point, ray, travelSeconds, smoothing }: Readonly<DragStep>): void {
    dragPlane.setFromNormalAndCoplanarPoint(this.plane.normal, point)
    if (ray.intersectPlane(dragPlane, hit) === null) return

    offset.subVectors(point, hit)
    const maximumStep = MAXIMUM_DRAG_STEP_PER_HEIGHT * Math.max(this.plane.distanceToPoint(camera.position), this.minimumHeightMeters)

    if (offset.length() > maximumStep) offset.setLength(maximumStep)

    camera.position.add(offset)
    camera.updateMatrixWorld()
    if (travelSeconds > 0) this.panVelocity.lerp(offset.divideScalar(travelSeconds), smoothing)
  }

  protected stepPanFling(camera: PerspectiveCamera, deltaSeconds: number): void {
    camera.position.addScaledVector(this.panVelocity, deltaSeconds)
    camera.updateMatrixWorld()
  }

  /**
   * One zoom step to the pointer, for a wheel's `pixels` (negative in, positive out), along the line through the point
   * under the pointer, which stays under it. On the sky, along where the camera looks.
   */
  protected zoom(camera: PerspectiveCamera, pixels: number): void {
    const pointer = this.pointer
    const point = pointer === null ? null : this.pointUnder(pointer.xPixels, pointer.yPixels, zoomPoint)
    const share = pixels < 0 ? 1 - Math.exp(-pixels * WHEEL_SCALE_PER_PIXEL) : Math.exp(-pixels * WHEEL_SCALE_PER_PIXEL) - 1

    if (point !== null) {
      if (pixels < 0) zoomTowards(camera, point, share, this.minimumHeightMeters)
      else {
        // Out no higher than the map's top height, where the step would otherwise be clamped and slide the map.
        const height = this.plane.distanceToPoint(camera.position)
        const pointHeight = this.plane.distanceToPoint(point)
        const room = this.earth.view.maximumFlatCameraHeightMeters(camera) - pointHeight
        const limitedShare = height - pointHeight > 0 ? Math.min(share, room / (height - pointHeight) - 1) : 0

        if (limitedShare > 0) {
          camera.position
            .sub(point)
            .multiplyScalar(1 + limitedShare)
            .add(point)
        }
      }
    } else {
      const height = Math.max(this.plane.distanceToPoint(camera.position), this.minimumHeightMeters)

      forward.set(0, 0, -1).transformDirection(camera.matrixWorld)
      camera.position.addScaledVector(forward, (pixels < 0 ? share : -share) * height)
    }

    camera.updateMatrixWorld()
  }

  protected settle(camera: PerspectiveCamera): void {
    // Not while dragging or flinging: the grabbed point and the fling's pivot are world points that would not follow
    // a wrap back to the middle copy of the world.
    const busy = this.press !== null || this.fling !== 'none'

    // A fling into the poles' bound would push against it for nothing, and hold off the wrap.
    if (this.earth.view.constrainFlatCamera(camera, { wrap: !busy }) && this.fling === 'pan') this.fling = 'none'

    // The map is not raycast, so the camera is kept out of the relief by hand.
    this.updateTerrainHeight(camera)
    const height = this.plane.distanceToPoint(camera.position)
    const lowest = this.terrainHeightMeters + this.minimumHeightMeters

    if (height < lowest) {
      camera.position.addScaledVector(this.plane.normal, lowest - height)
      camera.updateMatrixWorld()
    }

    fitClippingPlanes(camera, Math.max(height, lowest) - this.terrainHeightMeters)
  }

  applyTwoFingerGesture(gesture: TwoFingerFrame): void {
    const camera = this.camera as PerspectiveCamera | null

    if (camera === null || !camera.isPerspectiveCamera) return

    this.beginFrame(camera)
    this.stopMotion()
    if (gesture.mode === 'transform') {
      applyTwoFingerTransformOnPlane(camera, this.plane, gesture, {
        minimumHeightMeters: this.terrainHeightMeters + this.minimumHeightMeters,
        maximumHeightMeters: this.earth.view.maximumFlatCameraHeightMeters(camera),
      })

      return
    }

    if (getScreenRay(camera, screenCenter).intersectPlane(this.plane, gesturePivot) === null) return

    this.updateTiltRange()
    gestureTilt.up = this.plane.normal
    gestureTilt.maximumTiltRadians = this.rangeMaximumTiltRadians
    applyTwoFingerTilt(camera, gesture, gestureTilt)
  }

  /**
   * Highest point under the camera, in map metres: of the visible terrain tiles, from their regions, and of the tilesets.
   * The terrain's is worked out again only when the camera moved across the map or the visible tiles changed.
   */
  protected updateTerrainHeight(camera: PerspectiveCamera): void {
    const { terrain, tilesets, view } = this.earth

    cameraFlat.copy(camera.position).applyMatrix4(view.earthToFlat)
    const latitudeRadians = mercatorYToLatitude(cameraFlat.y)
    const longitudeRadians = MathUtils.euclideanModulo(mercatorXToLongitude(cameraFlat.x) + Math.PI, 2 * Math.PI) - Math.PI

    this.readTerrainHeight(terrain, longitudeRadians, latitudeRadians)
    this.terrainHeightMeters = this.highestTerrainMeters
    if (tilesets === undefined || tilesets.size === 0) return

    const heightToMap = mercatorScaleFactor(latitudeRadians) * view.scale
    const cameraHeightMeters = (cameraFlat.z * view.scale - this.minimumHeightMeters) / heightToMap
    const top = tilesets.sampleElevation(longitudeRadians, latitudeRadians, cameraHeightMeters)

    if (top !== null) this.terrainHeightMeters = Math.max(this.terrainHeightMeters, top * heightToMap)
  }

  protected readTerrainHeight(terrain: Earth['terrain'], longitudeRadians: number, latitudeRadians: number): void {
    const tiles = terrain?.tiles

    if (terrain === null || terrain === undefined || tiles === undefined) {
      this.highestTerrainMeters = 0
      this.terrainSource = null

      return
    }

    if (
      cameraFlat.x === this.terrainCameraX &&
      cameraFlat.y === this.terrainCameraY &&
      terrain.visibleTilesVersion === this.terrainTilesVersion &&
      terrain === this.terrainSource
    ) {
      return
    }

    this.terrainCameraX = cameraFlat.x
    this.terrainCameraY = cameraFlat.y
    this.terrainTilesVersion = terrain.visibleTilesVersion
    this.terrainSource = terrain
    const highest = highestRegionHeight(tiles.visibleTiles as Set<RegionTile>, longitudeRadians, latitudeRadians)

    // The ground as drawn: exaggerated (raw tile regions hold the data's heights).
    this.highestTerrainMeters = highest * (terrain.exaggeration ?? 1) * mercatorScaleFactor(latitudeRadians) * this.earth.view.scale
  }
}

interface RegionTile {
  boundingVolume?: { region?: number[] }
}

/** The highest top (metres, 0 at least) of the tiles whose region holds the position: `[west, south, east, north, bottom, top]`. */
const highestRegionHeight = (tiles: Iterable<RegionTile>, longitudeRadians: number, latitudeRadians: number): number => {
  let highest = 0

  for (const tile of tiles) {
    const region = tile.boundingVolume?.region

    if (region === undefined) continue

    if (longitudeRadians < region[0]! || longitudeRadians > region[2]! || latitudeRadians < region[1]! || latitudeRadians > region[3]!) continue

    highest = Math.max(highest, region[5]!)
  }

  return highest
}

/**
 * Near and far planes for a camera at this height above the map: the whole visible map, with depth to spare.
 * @internal
 */
export const fitClippingPlanes = (camera: Camera & { near: number; far: number; updateProjectionMatrix?: () => void }, heightMeters: number): void => {
  const height = Math.max(Math.abs(heightMeters), 1)
  const near = Math.max(0.1, height * 1e-3)
  const far = Math.max(height * 100, 1e8)

  if (camera.near === near && camera.far === far) return

  camera.near = near
  camera.far = far
  camera.updateProjectionMatrix?.()
}
