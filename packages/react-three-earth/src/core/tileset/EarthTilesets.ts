import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { MathUtils, Raycaster, Vector3, type Camera, type Intersection, type Object3D } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

import { wrapMercatorXNear } from '../../view/webMercator.js'
import type { Earth } from '../Earth.js'
import type { ElevatedTuple } from '../geographicTuple.js'
import { wrapLongitudeDegrees, type ScreenPosition } from '../projection.js'
import type { Tileset, TilesetFrame } from '../Tileset.js'
import { readFeature } from './tileFeatures.js'

/** What `earth.pickTileset` finds under a screen point. */
export interface TilesetHit {
  tileset: Tileset
  position: ElevatedTuple
  /** The point in the scene. */
  point: Vector3
  distanceMeters: number
  /** The three.js object hit: a mesh, point cloud or splats of one tile. */
  object: Object3D
  /** The number of the feature hit (a building, a room) within its tile, or null where the tile names none. */
  featureId: number | null
  /** The feature's properties by name, from the tile's batch table or glTF metadata. Untrusted: escape them as HTML. */
  properties: Record<string, unknown>
}

/** Where rays down to the ground start when a tileset's own top is out of reach (a tileset of the whole Earth). */
const HIGHEST_GROUND_METERS = 9_000

const raycaster = new Raycaster()
const groundPoint = new Vector3()
const up = new Vector3()
// 3d-tiles-renderer's `getPositionToCartographic` writes the fields `lat`, `lon` and `height`
const cartographic = { ['lat']: 0, lon: 0, height: 0 }

/** Whether a region holds a position (radians); its longitudes may run past ±π. */
const regionHolds = (region: readonly number[], longitudeRadians: number, latitudeRadians: number): boolean => {
  const [west, south, east, north] = region as [number, number, number, number]

  if (latitudeRadians < south || latitudeRadians > north) return false

  return MathUtils.euclideanModulo(longitudeRadians - west, 2 * Math.PI) <= east - west
}

/**
 * The tilesets of an `Earth` (`earth.tilesets`): updated with it, and met by rays as the ground is. Iterate it to list them.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * for (const tileset of earth.tilesets) tileset.visible = false
 * ```
 */
export class EarthTilesets implements Iterable<Tileset> {
  protected readonly entries = new Map<Tileset, () => void>()
  protected version = 0
  /** The last `sampleElevation`, for a camera at rest and the several readers of one frame. */
  protected readonly lastSample = { version: -1, longitudeRadians: 0, latitudeRadians: 0, heightMeters: null as number | null }
  protected readonly frame: TilesetFrame = { camera: null as unknown as Camera, renderer: null as unknown as WebGPURenderer, atmosphere: null }

  constructor(protected readonly earth: Earth) {}

  get size(): number {
    return this.entries.size
  }

  [Symbol.iterator](): Iterator<Tileset> {
    return this.entries.keys()
  }

  has(tileset: Tileset): boolean {
    return this.entries.has(tileset)
  }

  /** False when it is there already. */
  add(tileset: Tileset): boolean {
    if (this.entries.has(tileset)) return false

    this.version++
    tileset.setView(this.earth.view)
    this.earth.add(tileset.object)
    this.entries.set(
      tileset,
      tileset.addFrameRequestListener(() => this.earth.requestFrame()),
    )
    this.earth.requestFrame()

    return true
  }

  delete(tileset: Tileset): boolean {
    const stopRequests = this.entries.get(tileset)

    if (stopRequests === undefined) return false

    stopRequests()
    // With its own count, which leaves the sum: `groundVersion` never comes back to a value it had.
    this.version += tileset.groundVersion + 1
    this.entries.delete(tileset)
    tileset.setView(null)
    this.earth.remove(tileset.object)
    this.earth.requestFrame()

    return true
  }

  /** @hot */
  update(camera: Camera, renderer: WebGPURenderer): void {
    const { frame } = this

    frame.camera = camera
    frame.renderer = renderer
    frame.atmosphere = this.earth.atmosphere
    for (const tileset of this.entries.keys()) tileset.update(frame)
  }

  get loading(): boolean {
    for (const tileset of this.entries.keys()) if (tileset.loading) return true

    return false
  }

  get waitingForFirstCompile(): boolean {
    for (const tileset of this.entries.keys()) if (tileset.waitingForFirstCompile) return true

    return false
  }

  /** Goes up whenever a ray to the ground may answer differently: tiles shown, hidden or moved, a tileset added. */
  get groundVersion(): number {
    let version = this.version

    for (const tileset of this.entries.keys()) version += tileset.groundVersion

    return version
  }

  /** The nearest point a ray meets on the tilesets that count as ground, or null. */
  raycastGround(caster: Raycaster): Intersection | null {
    let closest: Intersection | null = null

    for (const tileset of this.entries.keys()) {
      if (!tileset.ground) continue

      const hit = tileset.raycast(caster)

      if (hit !== null && (closest === null || hit.distance < closest.distance)) closest = hit
    }

    return closest
  }

  /**
   * Height of the highest loaded ground tile at a position (radians), in metres above the ellipsoid as `Terrain.sampleElevation`,
   * or null where there is none, and while the view morphs. One raycast; the same position again costs none until tiles
   * change. `belowMeters`: null at once where no tile can reach that high, for a camera far above the tops.
   */
  sampleElevation(longitudeRadians: number, latitudeRadians: number, belowMeters = -Infinity): number | null {
    if (this.entries.size === 0) return null

    const last = this.lastSample
    const version = this.groundVersion

    if (last.version === version && last.longitudeRadians === longitudeRadians && last.latitudeRadians === latitudeRadians) return last.heightMeters

    const top = this.topAt(longitudeRadians, latitudeRadians)

    if (top !== null && top < belowMeters) return null

    last.version = version
    last.longitudeRadians = longitudeRadians
    last.latitudeRadians = latitudeRadians
    last.heightMeters = this.castDown(longitudeRadians, latitudeRadians, top)

    return last.heightMeters
  }

  protected castDown(longitudeRadians: number, latitudeRadians: number, top: number | null): number | null {
    const { view } = this.earth

    if (top === null || (view.morph !== 0 && view.morph !== 1)) return null

    this.aimDown(longitudeRadians, latitudeRadians, top + 10)
    const hit = this.raycastGround(raycaster)

    return hit === null ? null : this.toPosition(hit.point)[2]
  }

  /** The highest a ground tileset may reach over a position (radians), in metres, or null where none stands. */
  topAt(longitudeRadians: number, latitudeRadians: number): number | null {
    let top: number | null = null

    for (const tileset of this.entries.keys()) {
      if (!tileset.ground || !tileset.visible) continue

      const region = tileset.region()

      if (region === null) continue

      // A tileset of the whole Earth has no corners to measure a region from.
      const wide = tileset.spansTheEarth

      if (!wide && !regionHolds(region, longitudeRadians, latitudeRadians)) continue

      top = Math.max(top ?? -Infinity, wide ? HIGHEST_GROUND_METERS : region[5]!)
    }

    return top
  }

  /** `earth.pickTileset`. */
  pick(screen: ScreenPosition, { through = false }: { through?: boolean } = {}): TilesetHit | null {
    if (this.entries.size === 0) return null

    const { earth } = this

    raycaster.near = 0
    raycaster.far = Infinity
    earth.camera.screenRay(screen, raycaster.ray)
    let found: { tileset: Tileset; hit: Intersection } | null = null

    for (const tileset of this.entries.keys()) {
      const hit = tileset.raycast(raycaster)

      if (hit !== null && (found === null || hit.distance < found.hit.distance)) found = { tileset, hit }
    }

    if (found === null) return null

    const { tileset, hit } = found

    if (!through && this.hiddenByTerrain(screen, hit)) return null

    return {
      tileset,
      position: this.toPosition(hit.point),
      point: hit.point,
      distanceMeters: hit.distance,
      object: hit.object,
      ...readFeature(hit),
    }
  }

  /** Whether a hill of the terrain, or the globe itself, stands before a hit. */
  protected hiddenByTerrain(screen: ScreenPosition, hit: Intersection): boolean {
    const distance = this.earth.camera.distanceToTerrain(screen)

    // A little ground over the foot of a building still leaves the building what one meant to pick.
    if (distance !== null) return distance < hit.distance * 0.99 - 1

    return this.earth.view.morph !== 1 && this.behindTheGlobe(hit)
  }

  /** Beyond the horizon, where no terrain is loaded to tell. Not by height: ground below the ellipsoid is common. */
  protected behindTheGlobe(hit: Intersection): boolean {
    const { ray } = raycaster

    if (WGS84_ELLIPSOID.intersectRay(ray, groundPoint) === null || groundPoint.distanceTo(ray.origin) > hit.distance) return false

    return WGS84_ELLIPSOID.getPositionToNormal(hit.point, up).dot(ray.direction) > 0
  }

  protected aimDown(longitudeRadians: number, latitudeRadians: number, heightMeters: number): void {
    const { view } = this.earth
    const { origin, direction } = raycaster.ray

    raycaster.near = 0
    raycaster.far = Infinity
    if (view.morph === 1) {
      view.geodeticToFlat(longitudeRadians, latitudeRadians, heightMeters, origin)
      origin.x = wrapMercatorXNear(origin.x, view.worldCopyReferenceXMeters)
      origin.applyMatrix4(view.flatToEarth)
      direction.copy(view.anchorUp).negate()

      return
    }

    WGS84_ELLIPSOID.getCartographicToPosition(latitudeRadians, longitudeRadians, heightMeters, origin)
    direction.copy(WGS84_ELLIPSOID.getPositionToNormal(origin, up)).negate()
  }

  protected toPosition(point: Vector3): ElevatedTuple {
    const { view } = this.earth

    if (view.morph === 1) {
      const { longitudeRadians, latitudeRadians, heightMeters } = view.flatToGeodetic(groundPoint.copy(point).applyMatrix4(view.earthToFlat))

      return [wrapLongitudeDegrees(MathUtils.radToDeg(longitudeRadians)), MathUtils.radToDeg(latitudeRadians), heightMeters]
    }

    WGS84_ELLIPSOID.getPositionToCartographic(point, cartographic)

    return [MathUtils.radToDeg(cartographic.lon), MathUtils.radToDeg(cartographic.lat), cartographic.height]
  }

  dispose(): void {
    for (const tileset of [...this.entries.keys()]) {
      this.delete(tileset)
      tileset.dispose()
    }
  }
}
