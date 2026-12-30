import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Ray, Vector3, type Camera } from 'three'

import { wrapMercatorXNear } from '../../view/webMercator.js'
import { placeCameraAround, type CameraPlacement } from '../camera.js'
import type { Earth } from '../Earth.js'
import type { EarthCamera, MapView, MapViewChange } from '../EarthCamera.js'
import type { ElevatedTuple } from '../geographicTuple.js'
import { headingAndPitch, intersectEllipsoidOrHorizon, wrapLongitudeDegrees, type HeadingAndPitch, type LocalFrame } from '../projection.js'
import {
  focalLengthPixels,
  groundMetersPerPixelToZoom,
  mercatorMetersPerPixelToZoom,
  zoomToGroundMetersPerPixel,
  zoomToMercatorMetersPerPixel,
} from '../zoom.js'
import type { CameraRays } from './CameraRays.js'

/** The parts of an `EarthCamera` its view reading and placing use. */
export interface MapViewPlacementOptions {
  earth: Earth
  camera: EarthCamera
  rays: CameraRays
  requireCamera: () => Camera
  requireViewport: () => { width: number; height: number }
}

/** The heading, tilt and distance of a camera around a point, as `readAround` writes them. */
export interface ViewAround {
  headingDegrees: number
  pitchDegrees: number
  distanceMeters: number
}

/** A change resolved against the current view, in the units `place` works in. Reused: one per placement. */
interface Placement {
  longitudeDegrees: number
  latitudeDegrees: number
  heightMeters: number
  headingRadians: number
  pitchRadians: number
}

const ray = new Ray()
const flatRay = new Ray()
const cameraPosition = new Vector3()
const forward = new Vector3()
const cameraUp = new Vector3()
const east = new Vector3()
const north = new Vector3()
const up = new Vector3()
const surfacePoint = new Vector3()
const flatPoint = new Vector3()
const scenePoint = new Vector3()
const flatScenePoint = new Vector3()
const viewPoint = new Vector3()
const localFrame: LocalFrame = { east, north, up }
const cameraPlacement: CameraPlacement = { target: surfacePoint, east, north, up, headingRadians: 0, pitchRadians: 0, distanceMeters: 0 }
// 3d-tiles-renderer's `getPositionToCartographic` writes the fields `lat`, `lon` and `height`
const cartographic = { ['lat']: 0, lon: 0, height: 0 }

/** True when a change gives a new centre. */
export const movesCenter = (change: MapViewChange): boolean => {
  return change.center !== undefined
}

/** Animation frames give every field: no need to read the current view (a terrain raycast). */
const isCompleteChange = (change: MapViewChange): boolean => {
  return (
    typeof change.center?.[2] === 'number' &&
    (change.zoom !== undefined || change.distanceMeters !== undefined) &&
    change.headingDegrees !== undefined &&
    change.pitchDegrees !== undefined
  )
}

/**
 * Reads the map view from an `EarthCamera`'s camera and places the camera for a view, on the globe and on the flat map.
 *
 * @internal
 */
export class MapViewPlacement {
  protected readonly placement: Placement = { longitudeDegrees: 0, latitudeDegrees: 0, heightMeters: 0, headingRadians: 0, pitchRadians: 0 }

  protected readonly offset = { rightPixels: 0, downPixels: 0 }
  protected readonly angles: HeadingAndPitch = { headingRadians: 0, pitchRadians: 0 }

  constructor(protected readonly options: MapViewPlacementOptions) {}

  /** `getView`, on the ellipsoid (the map's plane in 2D) when `followTerrain` is false: no terrain raycast. */
  read(followTerrain: boolean): MapView {
    const camera = this.options.requireCamera()
    const { width, height } = this.options.requireViewport()
    const focalLength = focalLengthPixels(camera, height)

    cameraPosition.setFromMatrixPosition(camera.matrixWorld)
    forward.set(0, 0, -1).transformDirection(camera.matrixWorld)
    cameraUp.set(0, 1, 0).transformDirection(camera.matrixWorld)
    const { rightPixels, downPixels } = this.paddingOffset()

    if (rightPixels === 0 && downPixels === 0) ray.set(cameraPosition, forward)
    else this.options.rays.setScreenRay(width / 2 + rightPixels, height / 2 + downPixels, ray)

    return this.options.camera.onFlatMap ? this.readFlatMapView(focalLength, followTerrain) : this.readGlobeView(focalLength, followTerrain)
  }

  /** `EarthCamera.jumpTo` without stopping animations or asking for a frame: what each animation frame calls. */
  place(change: MapViewChange): void {
    const camera = this.options.requireCamera()
    const focalLength = focalLengthPixels(camera, this.options.requireViewport().height)
    const current = isCompleteChange(change) ? null : this.options.camera.getView()
    const zoom = change.zoom ?? (change.distanceMeters === undefined ? current!.zoom : undefined)

    this.resolvePlacement(change, current)
    const distanceMeters = this.options.camera.onFlatMap
      ? this.placeOnFlatMap(camera, zoom, change.distanceMeters, focalLength)
      : this.placeOnGlobe(camera, zoom, change.distanceMeters, focalLength)

    this.shiftForPadding(camera, distanceMeters / focalLength)
  }

  /**
   * How far the padded centre sits from the middle of the screen, in CSS pixels (right and down). The object is reused.
   *
   * @hot
   */
  paddingOffset(): { rightPixels: number; downPixels: number } {
    const { topPixels, rightPixels, bottomPixels, leftPixels } = this.options.camera.padding
    const offset = this.offset

    offset.rightPixels = (leftPixels - rightPixels) / 2
    offset.downPixels = (topPixels - bottomPixels) / 2

    return offset
  }

  /** The zoom at which the camera is this far from a centre at this latitude. */
  distanceToZoom(distanceMeters: number, latitudeDegrees: number): number {
    const focalLength = focalLengthPixels(this.options.requireCamera(), this.options.requireViewport().height)

    if (this.options.camera.onFlatMap) return mercatorMetersPerPixelToZoom(distanceMeters / (focalLength * this.options.earth.view.scale))

    return groundMetersPerPixelToZoom(distanceMeters / focalLength, latitudeDegrees)
  }

  /**
   * Reads the camera's heading, tilt and distance (along its axis) from a point, into `target`: the view the user's
   * zoom, turn or tilt left since the last frame. No terrain raycast. Keeps the last distance when the point is behind.
   */
  readAround(center: ElevatedTuple, target: ViewAround): void {
    const camera = this.options.requireCamera()

    camera.updateMatrixWorld()
    cameraPosition.setFromMatrixPosition(camera.matrixWorld)
    forward.set(0, 0, -1).transformDirection(camera.matrixWorld)
    cameraUp.set(0, 1, 0).transformDirection(camera.matrixWorld)
    const longitude = MathUtils.degToRad(center[0])
    const latitude = MathUtils.degToRad(center[1])
    const angles = this.options.camera.onFlatMap
      ? this.flatAnglesAround(longitude, latitude, center[2])
      : this.globeAnglesAround(longitude, latitude, center[2])
    const distanceMeters = scenePoint.sub(cameraPosition).dot(forward)

    if (Number.isFinite(distanceMeters) && distanceMeters > 0) target.distanceMeters = distanceMeters

    target.headingDegrees = MathUtils.radToDeg(angles.headingRadians)
    target.pitchDegrees = MathUtils.radToDeg(angles.pitchRadians)
  }

  protected readGlobeView(focalLength: number, followTerrain: boolean): MapView {
    const point = (followTerrain ? this.options.rays.intersectTerrain(ray, surfacePoint) : null) ?? intersectEllipsoidOrHorizon(ray, surfacePoint)
    // Looking away from the Earth: use the point under the camera.
    const center = point ?? WGS84_ELLIPSOID.getPositionToSurfacePoint(cameraPosition, surfacePoint)

    WGS84_ELLIPSOID.getPositionToCartographic(center, cartographic)
    WGS84_ELLIPSOID.getEastNorthUpAxes(cartographic.lat, cartographic.lon, east, north, up)
    // Along the camera's axis (the same as straight to the centre without padding).
    const distanceMeters = cameraPosition.distanceTo(center) * ray.direction.dot(forward)
    const latitudeDegrees = MathUtils.radToDeg(cartographic.lat)
    const { headingRadians, pitchRadians } = headingAndPitch(forward, cameraUp, localFrame, this.angles)

    return {
      center: [MathUtils.radToDeg(cartographic.lon), latitudeDegrees, cartographic.height],
      zoom: groundMetersPerPixelToZoom(distanceMeters / focalLength, latitudeDegrees),
      headingDegrees: MathUtils.radToDeg(headingRadians),
      pitchDegrees: MathUtils.radToDeg(pitchRadians),
      distanceMeters,
    }
  }

  protected readFlatMapView(focalLength: number, followTerrain: boolean): MapView {
    const view = this.options.earth.view
    const rays = this.options.rays

    rays.toFlatRay(ray, flatRay)
    // Looking above the map's horizon: use the point under the camera.
    const center = rays.intersectFlatMap(flatRay, flatPoint, followTerrain) ?? flatPoint.copy(flatRay.origin).setZ(0)
    const { longitudeRadians, latitudeRadians, heightMeters } = view.flatToGeodetic(center)
    // Flat coordinates are Web Mercator metres; the map is `view.scale` ECEF metres per flat unit. Along the
    // camera's axis, as on the globe.
    const flatForward = viewPoint.copy(forward).transformDirection(view.earthToFlat)
    const flatDistance = flatRay.origin.distanceTo(center) * flatRay.direction.dot(flatForward)

    east.set(1, 0, 0)
    north.set(0, 1, 0)
    up.set(0, 0, 1)
    const { headingRadians, pitchRadians } = headingAndPitch(flatForward, cameraUp.transformDirection(view.earthToFlat), localFrame, this.angles)

    return {
      center: [wrapLongitudeDegrees(MathUtils.radToDeg(longitudeRadians)), MathUtils.radToDeg(latitudeRadians), heightMeters],
      zoom: mercatorMetersPerPixelToZoom(flatDistance / focalLength),
      headingDegrees: MathUtils.radToDeg(headingRadians),
      pitchDegrees: MathUtils.radToDeg(pitchRadians),
      distanceMeters: flatDistance * view.scale,
    }
  }

  /** Fills `placement` from the change, the current view standing in for what it leaves out. */
  protected resolvePlacement(change: MapViewChange, current: MapView | null): void {
    const placement = this.placement

    placement.longitudeDegrees = change.center?.[0] ?? current!.center[0]
    placement.latitudeDegrees = change.center?.[1] ?? current!.center[1]
    placement.heightMeters = this.placementHeight(change, current)
    placement.headingRadians = MathUtils.degToRad(change.headingDegrees ?? current!.headingDegrees)
    placement.pitchRadians = MathUtils.degToRad(change.pitchDegrees ?? current!.pitchDegrees)
  }

  /** The height asked for, or the terrain's under a new centre (0 where none is loaded), or the current one. */
  protected placementHeight(change: MapViewChange, current: MapView | null): number {
    const requestedHeight = change.center?.[2]

    if (typeof requestedHeight === 'number') return requestedHeight

    if (!movesCenter(change)) return current!.center[2]

    const { longitudeDegrees, latitudeDegrees } = this.placement

    return this.options.camera.queryTerrainElevation([longitudeDegrees, latitudeDegrees]) ?? 0
  }

  /** Places the camera around the placement on the flat map; returns its distance. */
  protected placeOnFlatMap(camera: Camera, zoom: number | undefined, distance: number | undefined, focalLength: number): number {
    const view = this.options.earth.view
    const { longitudeDegrees, latitudeDegrees, heightMeters } = this.placement
    const target = view.geodeticToFlat(MathUtils.degToRad(longitudeDegrees), MathUtils.degToRad(latitudeDegrees), heightMeters, flatPoint)

    // Onto the copy of the world around the camera (the anchor's when it is still).
    target.x = wrapMercatorXNear(target.x, view.worldCopyReferenceXMeters)
    target.applyMatrix4(view.flatToEarth)
    const distanceMeters = zoom === undefined ? distance! : zoomToMercatorMetersPerPixel(zoom) * focalLength * view.scale

    // The flat map's axes in ECEF: east and north along the plane, up its normal.
    east.setFromMatrixColumn(view.anchorFrame, 0)
    north.setFromMatrixColumn(view.anchorFrame, 1)
    up.copy(view.anchorUp)
    this.placeAround(camera, target, distanceMeters)

    return distanceMeters
  }

  /** Places the camera around the placement on the globe; returns its distance. */
  protected placeOnGlobe(camera: Camera, zoom: number | undefined, distance: number | undefined, focalLength: number): number {
    const { longitudeDegrees, latitudeDegrees, heightMeters } = this.placement
    const latitude = MathUtils.degToRad(latitudeDegrees)
    const longitude = MathUtils.degToRad(longitudeDegrees)
    const target = WGS84_ELLIPSOID.getCartographicToPosition(latitude, longitude, heightMeters, surfacePoint)

    WGS84_ELLIPSOID.getEastNorthUpAxes(latitude, longitude, east, north, up)
    const distanceMeters = zoom === undefined ? distance! : zoomToGroundMetersPerPixel(zoom, latitudeDegrees) * focalLength

    this.placeAround(camera, target, distanceMeters)

    return distanceMeters
  }

  /** Places the camera around `target` in the frame `east`, `north`, `up`, at the placement's heading and pitch. */
  protected placeAround(camera: Camera, target: Vector3, distanceMeters: number): void {
    cameraPlacement.target = target
    cameraPlacement.headingRadians = this.placement.headingRadians
    cameraPlacement.pitchRadians = this.placement.pitchRadians
    cameraPlacement.distanceMeters = distanceMeters
    placeCameraAround(camera, cameraPlacement)
  }

  /** With padding, slides the camera across its screen plane so the target shows at the padded centre. */
  protected shiftForPadding(camera: Camera, metersPerPixel: number): void {
    const { rightPixels, downPixels } = this.paddingOffset()

    if (rightPixels === 0 && downPixels === 0) return

    camera.position
      .addScaledVector(east.setFromMatrixColumn(camera.matrixWorld, 0).normalize(), -rightPixels * metersPerPixel)
      .addScaledVector(north.setFromMatrixColumn(camera.matrixWorld, 1).normalize(), downPixels * metersPerPixel)
    camera.updateMatrixWorld()
  }

  protected flatAnglesAround(longitude: number, latitude: number, heightMeters: number): { headingRadians: number; pitchRadians: number } {
    const view = this.options.earth.view
    const point = view.geodeticToFlat(longitude, latitude, heightMeters, flatPoint)

    point.x = wrapMercatorXNear(point.x, view.worldCopyReferenceXMeters)
    scenePoint.copy(point).applyMatrix4(view.flatToEarth)

    east.set(1, 0, 0)
    north.set(0, 1, 0)
    up.set(0, 0, 1)

    return headingAndPitch(
      viewPoint.copy(forward).transformDirection(view.earthToFlat),
      flatScenePoint.copy(cameraUp).transformDirection(view.earthToFlat),
      localFrame,
      this.angles,
    )
  }

  protected globeAnglesAround(longitude: number, latitude: number, heightMeters: number): { headingRadians: number; pitchRadians: number } {
    WGS84_ELLIPSOID.getCartographicToPosition(latitude, longitude, heightMeters, scenePoint)
    WGS84_ELLIPSOID.getEastNorthUpAxes(latitude, longitude, east, north, up)

    return headingAndPitch(forward, cameraUp, localFrame, this.angles)
  }
}
