import { WGS84_ELLIPSOID, type Tile } from '3d-tiles-renderer'
import { Box3, MathUtils, Matrix4, Quaternion, Sphere, Vector3, type Object3D } from 'three'

import { unrollMorphAt } from '../../tiles/FlatMapPlugin.js'
import type { ViewMorph } from '../../view/ViewMorph.js'
import { latitudeToMercatorY, longitudeToMercatorX, wrapMercatorXNear } from '../../view/webMercator.js'
import { placeOnMap, type MapFrame } from '../mapFrame.js'
import type { TileDrawState } from './tilesetState.js'

/** A tile wider than this is not drawn on the flat map: it stays rigid, and the globe's curve would lift its edges by over 20 km. */
const LARGEST_FLAT_TILE_RADIUS_METERS = 500_000

/** The part of 3DTilesRenderer's `TileBoundingVolume` (untyped) read here. */
export interface TileVolume {
  getSphere(target: Sphere): void
  getOBB(box: Box3, matrix: Matrix4): void
}

/** 3DTilesRenderer's data of a tile (`tile.engineData`), as three.js tiles hold it. */
export interface TileEngineData {
  scene: Object3D | null
  boundingVolume: TileVolume
  /** The tile's transform combined with all its parent tiles' transforms. */
  transform: Matrix4
}

/** The engine data of a tile. */
export const engineDataOf = (tile: Tile): TileEngineData => {
  return (tile as unknown as { engineData: TileEngineData }).engineData
}

/** Where a tile of a tileset stands, kept with it. */
interface PlacedTile {
  /** The tile scene's own transform in the tileset. */
  readonly matrix: Matrix4
  readonly draw: TileDrawState
  /** The placement it was measured for (`TilesetPlacement.version`). */
  version: number
  longitudeRadians: number
  latitudeRadians: number
  heightMeters: number
  radiusMeters: number
  /** From the globe's frame at the tile's centre to the tileset's frame, inverted: the tile seen from its centre. */
  readonly fromCenter: Matrix4
  flat: boolean
  /** The placement and the map's view its world matrices were last worked out for, and the copy of the world it is on. */
  placedVersion: number
  viewVersion: number
  eastMeters: number
}

const sphere = new Sphere()
const box = new Box3()
const boxMatrix = new Matrix4()
const corner = new Vector3()
const frame: MapFrame = { position: new Vector3(), quaternion: new Quaternion(), scale: 1 }
const frameMatrix = new Matrix4()
const frameScale = new Vector3()
// 3d-tiles-renderer's `getPositionToCartographic` writes the fields `lat`, `lon` and `height`
const cartographic = { ['lat']: 0, lon: 0, height: 0 }

/** The matrix that takes the axes of `placeOnMap` to the scene. */
const composeFrame = ({ position, quaternion, scale }: MapFrame, target: Matrix4): Matrix4 => {
  return target.compose(position, quaternion, frameScale.setScalar(scale))
}

/**
 * Where a tileset's tiles stand: `matrix` takes the tileset to the Earth (ECEF), and on the flat map each tile is moved
 * whole to its place there, turned and scaled as an `Anchor` at its centre.
 */
export class TilesetPlacement {
  /** From the tileset's coordinates to ECEF. Change it with `setMatrix`. */
  readonly matrix = new Matrix4()
  readonly inverse = new Matrix4()
  /** Goes up when `matrix` changes: what was measured through it is stale. */
  version = 0
  /** Set when tiles were shown or `matrix` changed: they are placed at the next `apply`. */
  dirty = true
  /** Upper bound on the radii of tiles drawn on the map, in Web Mercator metres. */
  mapRadiusMeters = 0
  protected readonly tiles = new WeakMap<object, PlacedTile>()
  protected readonly regions = new WeakMap<object, { version: number; region: number[] }>()
  /** Goes up with the morph and the map's anchor. */
  protected viewVersion = 0
  protected lastMorph = 0
  protected lastReferenceXMeters = 0
  protected readonly lastFlatToEarth = new Matrix4()

  setMatrix(matrix: Matrix4): void {
    this.matrix.copy(matrix)
    this.inverse.copy(matrix).invert()
    this.version++
    this.dirty = true
  }

  /** Keeps a loaded tile's own transform, before it is moved. */
  track(tile: Tile, scene: Object3D, draw: TileDrawState): void {
    scene.updateMatrix()
    scene.matrixAutoUpdate = false
    this.tiles.set(tile, {
      matrix: scene.matrix.clone(),
      draw,
      version: -1,
      longitudeRadians: 0,
      latitudeRadians: 0,
      heightMeters: 0,
      radiusMeters: 0,
      fromCenter: new Matrix4(),
      flat: false,
      placedVersion: -1,
      viewVersion: -1,
      eastMeters: 0,
    })
  }

  /**
   * Moves the tiles for this frame's view. Cheap at rest: tiles are placed again only when the view, `matrix` or the
   * tiles shown changed. Returns true when tiles moved.
   *
   * @hot
   */
  apply(visibleTiles: ReadonlySet<Tile>, activeTiles: ReadonlySet<Tile>, view: ViewMorph | null): boolean {
    const morph = view?.morph ?? 0

    const viewChanged = this.followView(view, morph)

    if (!this.dirty && !viewChanged) return false

    this.dirty = false
    let moved = false

    for (const tile of visibleTiles) if (this.placeTile(tile, view, morph)) moved = true

    // Active ones off screen too: raycasts test them.
    for (const tile of activeTiles) if (!visibleTiles.has(tile) && this.placeTile(tile, view, morph)) moved = true

    return moved
  }

  /** The x of the tile's centre on the copy of the map where it was placed. @hot */
  mapXOf(tile: Tile, view: ViewMorph): number {
    const placed = this.tiles.get(tile)

    return placed?.flat === true ? view.anchorMercatorXMeters + placed.eastMeters : view.worldCopyReferenceXMeters
  }

  /**
   * The region a tile covers (`[west, south, east, north, bottom, top]`, radians and metres), from its bounding box
   * where it stands on the Earth.
   */
  regionOf(tile: Tile): readonly number[] {
    let entry = this.regions.get(tile)

    if (entry?.version === this.version) return entry.region

    entry = { version: this.version, region: measureRegion(engineDataOf(tile).boundingVolume, this.matrix) }
    this.regions.set(tile, entry)

    return entry.region
  }

  /**
   * Whether the flat map's view differs from the last frame's, which it keeps.
   *
   * @hot
   */
  protected followView(view: ViewMorph | null, morph: number): boolean {
    if (view === null || morph === 0) {
      const changed = this.lastMorph !== 0

      this.lastMorph = 0

      return changed
    }

    const sameView = morph === this.lastMorph && this.lastFlatToEarth.equals(view.flatToEarth)

    // The reference follows the camera: each tile then tells whether another copy of the world is nearer.
    if (sameView && view.worldCopyReferenceXMeters === this.lastReferenceXMeters) return false

    if (!sameView) {
      this.viewVersion++
      this.mapRadiusMeters = 0
    }

    this.lastMorph = morph
    this.lastReferenceXMeters = view.worldCopyReferenceXMeters
    this.lastFlatToEarth.copy(view.flatToEarth)

    return true
  }

  /**
   * Places one tile, unless it stands where it should. True when it moved.
   *
   * @hot
   */
  protected placeTile(tile: Tile, view: ViewMorph | null, morph: number): boolean {
    const { scene } = engineDataOf(tile)
    const placed = this.tiles.get(tile)

    if (scene === null || placed === undefined) return false

    if (view === null || morph === 0) return this.placeOnGlobe(scene, placed)

    if (placed.version !== this.version) this.measure(tile, placed)

    const eastMeters = wrapMercatorXNear(longitudeToMercatorX(placed.longitudeRadians), view.worldCopyReferenceXMeters) - view.anchorMercatorXMeters

    if (placed.flat && placed.placedVersion === this.version && placed.viewVersion === this.viewVersion && placed.eastMeters === eastMeters) return false

    const northMeters = latitudeToMercatorY(placed.latitudeRadians) - latitudeToMercatorY(view.anchorLatitudeRadians)
    const tileMorph = unrollMorphAt(morph, Math.sqrt(eastMeters * eastMeters + northMeters * northMeters))

    placed.flat = true
    placed.placedVersion = this.version
    placed.viewVersion = this.viewVersion
    placed.eastMeters = eastMeters
    placed.draw.morph = tileMorph
    placed.draw.hidden = placed.radiusMeters >= LARGEST_FLAT_TILE_RADIUS_METERS
    scene.visible = !placed.draw.hidden
    composeFrame(placeOnMap(placed, view, tileMorph, frame), scene.matrix)
    // A tile grows with the latitude of its centre, which can differ from the latitude a ray asks about.
    if (morph === 1 && !placed.draw.hidden) this.mapRadiusMeters = Math.max(this.mapRadiusMeters, (placed.radiusMeters * frame.scale) / view.scale)

    scene.matrix.premultiply(this.inverse).multiply(placed.fromCenter)
    scene.updateMatrixWorld(true)

    return true
  }

  /** @hot */
  protected placeOnGlobe(scene: Object3D, placed: PlacedTile): boolean {
    if (!placed.flat && placed.placedVersion === this.version) return false

    placed.flat = false
    placed.placedVersion = this.version
    placed.draw.morph = 0
    placed.draw.hidden = false
    scene.visible = true
    scene.matrix.copy(placed.matrix)
    // The tiles' group moves its children only through their own automatic matrices, which these do without.
    scene.updateMatrixWorld(true)

    return true
  }

  protected measure(tile: Tile, placed: PlacedTile): void {
    engineDataOf(tile).boundingVolume.getSphere(sphere)
    sphere.applyMatrix4(this.matrix)
    WGS84_ELLIPSOID.getPositionToCartographic(sphere.center, cartographic)
    placed.version = this.version
    placed.longitudeRadians = cartographic.lon
    placed.latitudeRadians = cartographic.lat
    placed.heightMeters = cartographic.height
    placed.radiusMeters = sphere.radius
    composeFrame(placeOnMap(placed, null, 0, frame), frameMatrix)
    placed.fromCenter.copy(frameMatrix).invert().multiply(this.matrix).multiply(placed.matrix)
  }
}

/** `[west, south, east, north, bottom, top]` (radians, metres) of a tile's box, taken to ECEF by `matrix`. */
export const measureRegion = (volume: TileVolume, matrix: Matrix4): number[] => {
  volume.getOBB(box, boxMatrix)
  boxMatrix.premultiply(matrix)
  WGS84_ELLIPSOID.getPositionToCartographic(box.getCenter(corner).applyMatrix4(boxMatrix), cartographic)
  const centerLongitude = cartographic.lon
  let west = centerLongitude
  let east = centerLongitude
  let south = cartographic.lat
  let north = cartographic.lat
  let bottom = cartographic.height
  let top = cartographic.height

  for (let index = 0; index < 8; index++) {
    corner.set(index & 1 ? box.max.x : box.min.x, index & 2 ? box.max.y : box.min.y, index & 4 ? box.max.z : box.min.z).applyMatrix4(boxMatrix)
    WGS84_ELLIPSOID.getPositionToCartographic(corner, cartographic)
    // Around the centre, so a box across the antimeridian does not span the whole world.
    const longitude = centerLongitude + MathUtils.euclideanModulo(cartographic.lon - centerLongitude + Math.PI, 2 * Math.PI) - Math.PI

    west = Math.min(west, longitude)
    east = Math.max(east, longitude)
    south = Math.min(south, cartographic.lat)
    north = Math.max(north, cartographic.lat)
    bottom = Math.min(bottom, cartographic.height)
    top = Math.max(top, cartographic.height)
  }

  return [west, south, east, north, bottom, top]
}
