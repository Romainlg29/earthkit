import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Ray, Raycaster, Vector2, Vector3, type Camera, type Intersection } from 'three'

import { mercatorScaleFactor, WEB_MERCATOR_HALF_EXTENT_METERS } from '../../view/webMercator.js'
import type { Earth } from '../Earth.js'
import type { EarthCamera } from '../EarthCamera.js'
import type { ElevatedTuple, GroundedTuple } from '../geographicTuple.js'
import { wrapLongitudeDegrees, type ScreenPosition } from '../projection.js'
import type { Terrain } from '../Terrain.js'
import type { EarthTilesets } from '../tileset/EarthTilesets.js'

/** Height above the ellipsoid a terrain elevation ray starts from. */
const TERRAIN_RAY_START_HEIGHT_METERS = 100_000
/** Guesses of the terrain height under a ray on the flat map. */
const FLAT_MAP_RELIEF_ITERATIONS = 4

/** A raycast of the ground (the terrain and the tilesets) kept for the next read of the same ray (`CameraRays.raycastTerrain`). */
interface TerrainRaycast {
  terrain: Terrain | null
  visibleTilesVersion: number
  activeTilesVersion: number
  tilesetsVersion: number
  origin: Vector3
  direction: Vector3
  hit: Vector3 | null
}

/** The parts of an `EarthCamera` its rays read. */
export interface CameraRaysOptions {
  earth: Earth
  camera: EarthCamera
  /** The camera's `requireCamera`: the camera, its world matrix up to date, or an error that names the fix. */
  requireCamera: () => Camera
  /** The camera's `requireViewport`. */
  requireViewport: () => { width: number; height: number }
}

const ray = new Ray()
const flatRay = new Ray()
const raycaster = new Raycaster()
const hits: Intersection[] = []
const pointer = new Vector2()
const east = new Vector3()
const north = new Vector3()
const up = new Vector3()
const surfacePoint = new Vector3()
const flatPoint = new Vector3()
const tilesetPoint = new Vector3()
const viewPoint = new Vector3()
/** What `toScreen` returns, reused: read it before the next call. */
const screenResult = { inFront: false, inViewport: false }
// 3d-tiles-renderer's `getPositionToCartographic` writes the fields `lat`, `lon` and `height`
const cartographic = { ['lat']: 0, lon: 0, height: 0 }

/** Whether there are tilesets to meet (an earth stood in for by a partial object has none). */
const hasTilesets = (tilesets: EarthTilesets | undefined): tilesets is EarthTilesets => tilesets !== undefined && tilesets.size > 0

/**
 * Screen rays of an `EarthCamera` and where they meet the ground: the terrain, the ellipsoid or the flat map's relief.
 *
 * @internal
 */
export class CameraRays {
  /** The last terrain raycast (`raycastTerrain`): its ray, the terrain and its tiles then, and the hit. */
  protected lastTerrainRaycast: TerrainRaycast | null = null

  constructor(protected readonly options: CameraRaysOptions) {}

  /** `EarthCamera.unproject`. */
  unproject(screen: ScreenPosition): ElevatedTuple | null {
    this.setScreenRay(screen.xPixels, screen.yPixels, ray)
    if (this.options.camera.onFlatMap) {
      this.toFlatRay(ray, flatRay)
      const point = this.intersectFlatMap(flatRay, flatPoint)

      return point === null ? null : this.flatToPosition(point)
    }

    const point = this.intersectTerrain(ray, surfacePoint) ?? (WGS84_ELLIPSOID.intersectRay(ray, surfacePoint) as Vector3 | null)

    if (point === null) return null

    WGS84_ELLIPSOID.getPositionToCartographic(point, cartographic)

    return [MathUtils.radToDeg(cartographic.lon), MathUtils.radToDeg(cartographic.lat), cartographic.height]
  }

  /** `EarthCamera.queryTerrainElevation`. */
  queryTerrainElevation([longitudeDegrees, latitudeDegrees]: GroundedTuple): number | null {
    const { terrain, tilesets } = this.options.earth

    if (terrain === null && !hasTilesets(tilesets)) return null

    const latitude = MathUtils.degToRad(latitudeDegrees)
    const longitude = MathUtils.degToRad(longitudeDegrees)

    // The tiles of a tileset are moved on the flat map, where the terrain's stay on the globe: each is read on its own.
    if (hasTilesets(tilesets) && this.options.earth.view.morph !== 0) return this.options.earth.sampleGroundElevation(longitude, latitude)

    WGS84_ELLIPSOID.getCartographicToPosition(latitude, longitude, TERRAIN_RAY_START_HEIGHT_METERS, raycaster.ray.origin)
    WGS84_ELLIPSOID.getEastNorthUpAxes(latitude, longitude, east, north, up)
    raycaster.ray.direction.copy(up).negate()
    const point = this.raycastTerrain(surfacePoint)

    // A ray straight down a seam between two tiles can slip between their float32 edges: read the tile's mesh then.
    if (point === null) return terrain?.sampleElevation(longitude, latitude) ?? null

    WGS84_ELLIPSOID.getPositionToCartographic(point, cartographic)

    return cartographic.height
  }

  /** Screen position of a scene point, in CSS pixels, written to `target`. */
  toScreen(point: Vector3, target: ScreenPosition, camera: Camera = this.options.requireCamera()): { inFront: boolean; inViewport: boolean } {
    const { viewportWidthPixels: width, viewportHeightPixels: height } = this.options.camera

    // Throws the error that names the fix when no viewport is set.
    if (width <= 0 || height <= 0) this.options.requireViewport()

    viewPoint.copy(point).applyMatrix4(camera.matrixWorldInverse)
    const inFront = viewPoint.z < 0

    viewPoint.applyMatrix4(camera.projectionMatrix)
    target.xPixels = ((viewPoint.x + 1) / 2) * width
    target.yPixels = ((1 - viewPoint.y) / 2) * height
    screenResult.inFront = inFront
    screenResult.inViewport = inFront && target.xPixels >= 0 && target.xPixels <= width && target.yPixels >= 0 && target.yPixels <= height

    return screenResult
  }

  setScreenRay(xPixels: number, yPixels: number, target: Ray): Ray {
    const camera = this.options.requireCamera()
    const { width, height } = this.options.requireViewport()

    pointer.set((xPixels / width) * 2 - 1, 1 - (yPixels / height) * 2)
    raycaster.setFromCamera(pointer, camera)

    return target.copy(raycaster.ray)
  }

  /**
   * The surface position under a screen point, ignoring terrain: the ellipsoid, or the map's plane in 2D
   * (longitudes not wrapped, so they stay continuous across world copies). Null on sky.
   */
  unprojectOnSurface(xPixels: number, yPixels: number): [longitudeDegrees: number, latitudeDegrees: number] | null {
    this.setScreenRay(xPixels, yPixels, ray)
    if (this.options.camera.onFlatMap) {
      this.toFlatRay(ray, flatRay)
      if (flatRay.direction.z >= 0) return null

      const point = flatRay.at(-flatRay.origin.z / flatRay.direction.z, flatPoint)

      // The map ends north and south at the Web Mercator square; east and west, copies of the world repeat,
      // so a view wider than one world spans every longitude.
      point.y = Math.max(-WEB_MERCATOR_HALF_EXTENT_METERS, Math.min(WEB_MERCATOR_HALF_EXTENT_METERS, point.y))
      const { longitudeRadians, latitudeRadians } = this.options.earth.view.flatToGeodetic(point)

      return [MathUtils.radToDeg(longitudeRadians), MathUtils.radToDeg(latitudeRadians)]
    }

    if (WGS84_ELLIPSOID.intersectRay(ray, surfacePoint) === null) return null

    WGS84_ELLIPSOID.getPositionToCartographic(surfacePoint, cartographic)

    return [MathUtils.radToDeg(cartographic.lon), MathUtils.radToDeg(cartographic.lat)]
  }

  /** The first hit of a ray on the loaded terrain tiles (as on the globe) and ground tilesets, or null. */
  intersectTerrain(sceneRay: Ray, target: Vector3): Vector3 | null {
    raycaster.ray.copy(sceneRay)

    return this.raycastTerrain(target)
  }

  /**
   * The first hit of `raycaster`'s ray on the loaded terrain tiles and the ground tilesets, into `target`, or null. A raycast tests every
   * triangle of the tiles the ray crosses (milliseconds with real terrain), and several readers ask for the same ray
   * each frame: the last ray's hit is kept until the ray or the tiles it tests (active or visible) change.
   */
  raycastTerrain(target: Vector3): Vector3 | null {
    const { terrain, tilesets } = this.options.earth

    if (terrain === null && !hasTilesets(tilesets)) {
      // Let go of a terrain the earth no longer holds.
      this.lastTerrainRaycast = null

      return null
    }

    const last = this.lastTerrainRaycast

    if (last !== null && this.sameRaycast(last, terrain)) return last.hit === null ? null : target.copy(last.hit)

    hits.length = 0
    if (terrain !== null) raycaster.intersectObject(terrain.object, true, hits)

    let closest: Intersection | null = hasTilesets(tilesets) ? tilesets.raycastGround(raycaster) : null

    for (const hit of hits) if (closest === null || hit.distance < closest.distance) closest = hit

    hits.length = 0
    this.rememberRaycast(last, terrain, closest)

    return closest === null ? null : target.copy(closest.point)
  }

  /** A scene ray in flat coordinates (Web Mercator metres, z the scaled height). */
  toFlatRay(sceneRay: Ray, target: Ray): Ray {
    const view = this.options.earth.view

    target.origin.copy(sceneRay.origin).applyMatrix4(view.earthToFlat)
    target.direction.copy(sceneRay.direction).transformDirection(view.earthToFlat)

    return target
  }

  /**
   * Where a flat-coordinate ray meets the flat map's relief: it meets the plane at the terrain height found
   * under the last guess, a few times over. Exact on flat ground, within centimetres on slopes seen from
   * above. Null when the ray points above the map's horizon.
   */
  intersectFlatMap(flat: Ray, target: Vector3, followTerrain = true): Vector3 | null {
    const point = this.intersectRelief(flat, target, followTerrain)
    const { tilesets, view } = this.options.earth

    if (!followTerrain || !hasTilesets(tilesets)) return point

    raycaster.ray.origin.copy(flat.origin).applyMatrix4(view.flatToEarth)
    raycaster.ray.direction.copy(flat.direction).transformDirection(view.flatToEarth)
    const hit = tilesets.raycastGround(raycaster)

    if (hit === null) return point

    tilesetPoint.copy(hit.point).applyMatrix4(view.earthToFlat)
    if (point !== null && point.distanceToSquared(flat.origin) <= tilesetPoint.distanceToSquared(flat.origin)) return point

    return target.copy(tilesetPoint)
  }

  /** How far the loaded terrain is under a screen point, without the tilesets; null where none is loaded, and on sky. */
  distanceToTerrain({ xPixels, yPixels }: ScreenPosition): number | null {
    const { earth, camera } = this.options

    if (earth.terrain === null) return null

    this.setScreenRay(xPixels, yPixels, ray)
    if (camera.onFlatMap) {
      const point = this.intersectRelief(this.toFlatRay(ray, flatRay), flatPoint, true)

      if (point === null) return null

      const { longitudeRadians, latitudeRadians } = earth.view.flatToGeodetic(point)
      const longitude = MathUtils.degToRad(wrapLongitudeDegrees(MathUtils.radToDeg(longitudeRadians)))

      if (earth.terrain.sampleElevation(longitude, latitudeRadians) === null) return null

      return point.applyMatrix4(earth.view.flatToEarth).distanceTo(ray.origin)
    }

    raycaster.ray.copy(ray)
    hits.length = 0
    raycaster.intersectObject(earth.terrain.object, true, hits)
    const distance = hits.reduce((nearest, hit) => Math.min(nearest, hit.distance), Infinity)

    hits.length = 0

    return Number.isFinite(distance) ? distance : null
  }

  /** `intersectFlatMap` on the terrain alone. */
  protected intersectRelief(flat: Ray, target: Vector3, followTerrain: boolean): Vector3 | null {
    if (flat.direction.z >= 0) return null

    const earth = this.options.earth
    let heightFlat = 0
    const iterations = earth.terrain === null || !followTerrain ? 1 : FLAT_MAP_RELIEF_ITERATIONS

    for (let iteration = 0; iteration < iterations; iteration++) {
      const distance = (heightFlat - flat.origin.z) / flat.direction.z

      if (distance < 0) return iteration === 0 ? null : target

      flat.at(distance, target)
      if (iteration === iterations - 1) break

      const { longitudeRadians, latitudeRadians } = earth.view.flatToGeodetic(target)
      // The tile's mesh under the guess, not a raycast: each step reads a new point, and a raycast through the tiles costs
      // milliseconds where this tests a few triangles. Another copy of the world gives a longitude past ±180°.
      const longitude = MathUtils.degToRad(wrapLongitudeDegrees(MathUtils.radToDeg(longitudeRadians)))
      const elevation = earth.terrain!.sampleElevation(longitude, latitudeRadians)

      heightFlat = (elevation ?? 0) * mercatorScaleFactor(latitudeRadians)
    }

    return target
  }

  flatToPosition(flat: Vector3): ElevatedTuple {
    const { longitudeRadians, latitudeRadians, heightMeters } = this.options.earth.view.flatToGeodetic(flat)

    return [wrapLongitudeDegrees(MathUtils.radToDeg(longitudeRadians)), MathUtils.radToDeg(latitudeRadians), heightMeters]
  }

  protected sameRaycast(last: TerrainRaycast, terrain: Terrain | null): boolean {
    const { origin, direction } = raycaster.ray

    return (
      last.terrain === terrain &&
      last.visibleTilesVersion === (terrain?.visibleTilesVersion ?? 0) &&
      last.activeTilesVersion === (terrain?.activeTilesVersion ?? 0) &&
      last.tilesetsVersion === this.tilesetsVersion() &&
      last.origin.equals(origin) &&
      last.direction.equals(direction)
    )
  }

  /** Counts the tilesets' changes, and the view's: their tiles stand elsewhere on the flat map. */
  protected tilesetsVersion(): number {
    const { tilesets } = this.options.earth

    return hasTilesets(tilesets) ? tilesets.groundVersion : -1
  }

  protected rememberRaycast(last: TerrainRaycast | null, terrain: Terrain | null, closest: Intersection | null): void {
    const remembered = last ?? {
      terrain,
      visibleTilesVersion: 0,
      activeTilesVersion: 0,
      tilesetsVersion: -1,
      origin: new Vector3(),
      direction: new Vector3(),
      hit: null,
    }

    remembered.terrain = terrain
    remembered.visibleTilesVersion = terrain?.visibleTilesVersion ?? 0
    remembered.activeTilesVersion = terrain?.activeTilesVersion ?? 0
    remembered.tilesetsVersion = this.tilesetsVersion()
    remembered.origin.copy(raycaster.ray.origin)
    remembered.direction.copy(raycaster.ray.direction)
    remembered.hit = closest === null ? null : (remembered.hit ?? new Vector3()).copy(closest.point)
    this.lastTerrainRaycast = remembered
  }
}
