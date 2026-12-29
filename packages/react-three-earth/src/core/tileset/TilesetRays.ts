import { WGS84_ELLIPSOID, type Tile } from '3d-tiles-renderer'
import { BatchedMesh, InstancedMesh, MathUtils, Matrix3, Matrix4, Raycaster, Vector3, type Intersection, type Object3D } from 'three'

import type { ViewMorph } from '../../view/ViewMorph.js'
import { WEB_MERCATOR_HALF_EXTENT_METERS, mercatorScaleFactor, wrapMercatorXNear } from '../../view/webMercator.js'
import type { Tileset } from '../Tileset.js'
import type { TilesetPlacement } from './TilesetPlacement.js'
import { tileDrawStateOf } from './tilesetState.js'

/** A tileset of the whole Earth has no corners to measure a top from. */
const HIGHEST_GROUND_METERS = 9_000
/** Stop before the far side of the globe, allowing ground below the ellipsoid. */
const MAXIMUM_GROUND_DEPTH_METERS = WGS84_ELLIPSOID.radius.z

const elevationRay = new Raycaster()
const flatOrigin = new Vector3()
const hits: Intersection[] = []
const identity = new Matrix4()
const parentAxes = new Matrix3()
const instanceMatrix = new Matrix4()
const normalMatrix = new Matrix3()
const normal = new Vector3()

/** How high the tileset may reach at a position (radians), or null outside its region. @hot */
export const tilesetTopAt = (tileset: Tileset, longitudeRadians: number, latitudeRadians: number): number | null => {
  if (!tileset.visible) return null

  if (tileset.spansTheEarth) return HIGHEST_GROUND_METERS

  const region = tileset.region()

  if (region === null || latitudeRadians < region[1]! || latitudeRadians > region[3]!) return null

  // A region across the antimeridian runs past ±π.
  const west = region[0]!

  return MathUtils.euclideanModulo(longitudeRadians - west, 2 * Math.PI) <= region[2]! - west ? region[5]! : null
}

/** A vertical skirt seen edge-on may still meet a ray through rounding in the mesh's positions. @hot */
const isSkirt = (hit: Intersection): boolean => {
  if (hit.face == null) return false

  const { object, instanceId, batchId } = hit
  let matrix = object.matrixWorld

  if (instanceId !== undefined && object instanceof InstancedMesh) {
    object.getMatrixAt(instanceId, instanceMatrix)
    matrix = instanceMatrix.premultiply(matrix)
  } else if (batchId !== undefined && object instanceof BatchedMesh) {
    object.getMatrixAt(batchId, instanceMatrix)
    matrix = instanceMatrix.premultiply(matrix)
  }

  normal.copy(hit.face.normal).applyNormalMatrix(normalMatrix.getNormalMatrix(matrix))

  return Math.abs(normal.dot(elevationRay.ray.direction)) < 1e-6
}

/** Objects added after the tile loaded inherit its error from an ancestor. @hot */
const geometricErrorMetersOf = (object: Object3D): number | null => {
  for (let node: Object3D | null = object; node !== null; node = node.parent) {
    const draw = tileDrawStateOf(node)

    if (draw !== undefined) return draw.geometricErrorMeters
  }

  return null
}

/** Rays against one tileset, including the last height and its tile's geometric error. */
export class TilesetRays {
  readonly name = 'TILESET_RAYS'
  readonly priority = -1000
  protected mapXMeters = 0
  /** The renderer checks for this hook for every active tile. Only offer it near the map edge. */
  raycastTile: TilesetRays['wrapRay'] | undefined
  protected readonly parentMatrix = new Matrix4()
  protected transformed = false
  protected version = -1
  protected longitudeRadians = 0
  protected latitudeRadians = 0
  protected heightMeters: number | null = null
  protected errorMeters: number | null = null

  constructor(
    protected readonly tileset: Tileset,
    protected readonly placement: TilesetPlacement,
  ) {}

  /**
   * Neighbouring tiles can stand a world apart at the map edge. Move the height ray to each tile's copy,
   * leaving the intersection itself to the renderer and its other plugins.
   * @hot
   */
  protected wrapRay(tile: Tile, _scene: Object3D, raycaster: Raycaster): void {
    if (raycaster !== elevationRay) return

    const { view } = this.tileset.tiles

    if (view?.morph !== 1) return

    const xMeters = wrapMercatorXNear(flatOrigin.x, this.placement.mapXOf(tile, view))

    if (xMeters === this.mapXMeters) return

    this.mapXMeters = xMeters
    const { origin } = raycaster.ray

    origin.copy(flatOrigin).setX(xMeters).applyMatrix4(view.flatToEarth)
    if (this.transformed) origin.applyMatrix4(this.parentMatrix)
  }

  /** @hot */
  sampleElevation(view: ViewMorph | null, longitudeRadians: number, latitudeRadians: number): number | null {
    const { tileset } = this
    const { parent } = tileset.object
    const morph = view?.morph ?? 0

    if (parent === null || !tileset.visible || !tileset.ready || (morph !== 0 && morph !== 1)) return null

    if (view === null) parent.updateWorldMatrix(true, false)

    this.followParent()

    const version = tileset.groundVersion

    if (this.version === version && this.longitudeRadians === longitudeRadians && this.latitudeRadians === latitudeRadians) return this.heightMeters

    const top = tilesetTopAt(tileset, longitudeRadians, latitudeRadians)
    const heightMeters = top === null ? null : this.castDown(view, longitudeRadians, latitudeRadians, top + 10)

    this.version = version
    this.longitudeRadians = longitudeRadians
    this.latitudeRadians = latitudeRadians
    this.heightMeters = heightMeters

    return heightMeters
  }

  /** @hot */
  sampleElevationErrorMeters(view: ViewMorph | null, longitudeRadians: number, latitudeRadians: number): number | null {
    return this.sampleElevation(view, longitudeRadians, latitudeRadians) === null ? null : this.errorMeters
  }

  /** Follow each frame too: the parent can move away and back between two reads. @hot */
  followParent(): void {
    const { parent } = this.tileset.object

    if (parent === null || this.parentMatrix.equals(parent.matrixWorld)) return

    this.parentMatrix.copy(parent.matrixWorld)
    this.transformed = !this.parentMatrix.equals(identity)
    this.version = -1
    const { object } = this.tileset

    object.updateMatrixWorld(true)
    // TilesGroup updates visible children without force, but placement turned off their automatic matrices.
    for (const scene of object.children) scene.updateMatrixWorld(true)
  }

  /** @hot */
  protected castDown(view: ViewMorph | null, longitudeRadians: number, latitudeRadians: number, heightMeters: number): number | null {
    if ((this.tileset.tiles.activeTiles as Set<Tile>).size === 0) return null

    const { origin, direction } = elevationRay.ray
    let unitsPerMeter = 1

    this.raycastTile = undefined

    if (view?.morph === 1) {
      view.geodeticToFlat(longitudeRadians, latitudeRadians, heightMeters, flatOrigin)
      this.mapXMeters = wrapMercatorXNear(flatOrigin.x, view.worldCopyReferenceXMeters)
      origin.copy(flatOrigin).setX(this.mapXMeters).applyMatrix4(view.flatToEarth)
      direction.copy(view.anchorUp).negate()
      unitsPerMeter = view.scale * mercatorScaleFactor(latitudeRadians)

      // Only a tile within one drawn radius of the map edge can hold this point on a different copy.
      if (Math.abs(this.mapXMeters - view.worldCopyReferenceXMeters) >= WEB_MERCATOR_HALF_EXTENT_METERS - this.placement.mapRadiusMeters) {
        this.raycastTile = this.wrapRay
      }
    } else {
      WGS84_ELLIPSOID.getCartographicToPosition(latitudeRadians, longitudeRadians, 0, origin)
      WGS84_ELLIPSOID.getPositionToNormal(origin, direction).negate()
      origin.addScaledVector(direction, -heightMeters)
    }

    // Only the parent takes Earth coordinates to the scene. The tileset's own matrix places its tiles on Earth.
    if (this.transformed) {
      origin.applyMatrix4(this.parentMatrix)
      direction.applyMatrix3(parentAxes.setFromMatrix4(this.parentMatrix))
      const scale = direction.length()

      if (scale === 0) return null

      direction.divideScalar(scale)
      unitsPerMeter *= scale
    }

    elevationRay.far = view?.morph === 1 ? Infinity : (heightMeters + MAXIMUM_GROUND_DEPTH_METERS) * unitsPerMeter
    const hit = this.tileset.raycast(elevationRay)

    if (hit === null) return null

    this.errorMeters = geometricErrorMetersOf(hit.object)

    return heightMeters - hit.distance / unitsPerMeter
  }

  /** @hot */
  raycast(raycaster: Raycaster, morph: number): Intersection | null {
    const { tileset } = this

    if (!tileset.visible || tileset.object.parent === null || !tileset.ready) return null

    const tiles = tileset.tiles as unknown as { accelerateRaycast: boolean }
    const { accelerateRaycast } = tiles

    // The bounds the fast way walks stand on the globe. On the flat map each active tile is tested by its own sphere.
    if (morph !== 0) tiles.accelerateRaycast = false

    hits.length = 0
    raycaster.intersectObject(tileset.object, true, hits)
    tiles.accelerateRaycast = accelerateRaycast
    let closest: Intersection | null = null

    for (const hit of hits) {
      if (tileDrawStateOf(hit.object)?.hidden === true || (closest !== null && hit.distance >= closest.distance)) continue

      if (raycaster === elevationRay && isSkirt(hit)) continue

      closest = hit
    }

    hits.length = 0

    return closest
  }
}
