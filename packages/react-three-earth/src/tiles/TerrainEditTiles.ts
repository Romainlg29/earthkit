// Shows an app's terrain edits on the terrain's tiles, for `FlatMapPlugin`.
import type { Tile } from '3d-tiles-renderer'
import { Mesh, type BufferGeometry, type Matrix4, type Object3D } from 'three'

import type { GeographicBoundsRadians, TerrainEditSet } from '../core/terrainEdits.js'
import { applyTerrainEdits, editsOver, type HeightRangeMeters, type TileEdits } from './terrainEditApplication.js'
import { TERRAIN_SOURCE_POSITION_ATTRIBUTE } from './terrainEditSource.js'
import { forgetTileScene, rememberTileScene } from './terrainEditSplits.js'

/** 3DTilesRenderer 0.5.4's `UNLOADED` loading state (`constants.js`). */
const TILE_UNLOADED = 0

/** What 3DTilesRenderer keeps on a tile that this reads (0.5.4, private). */
interface EditableTile {
  boundingVolume?: { region?: number[] }
  internal?: { loadingState?: number }
  engineData?: { boundingVolume?: { setRegionData?(ellipsoid: unknown, ...region: number[]): void } }
}

/** What the edits need of the plugin that lays the tiles out. */
export interface TerrainEditHost {
  readonly tiles: { ellipsoid?: unknown; forEachLoadedModel(callback: (scene: Object3D, tile: Tile) => void): void } | null
  /** The terrain's exaggeration, which the tiles' bounding volumes are scaled by. Default: 1. */
  readonly exaggeration?: number
  /** The mesh's matrix into the tile set's frame (ECEF). */
  meshToEarth(mesh: Object3D, scene: Object3D): Matrix4
  /** Called for each loaded mesh whose vertices moved, to bring what was computed from them up to date. */
  onMeshMoved(mesh: Mesh, scene: Object3D, region: GeographicBoundsRadians | null): void
}

/** The tile's longitude and latitude bounds, radians, or null for a tile without a region. */
const tileRegion = (tile: Tile): GeographicBoundsRadians | null => {
  const region = (tile as EditableTile).boundingVolume?.region

  return region === undefined ? null : { west: region[0]!, south: region[1]!, east: region[2]!, north: region[3]! }
}

/** Whether two lists hold the same edit sets in the same order; a set never changes once made. */
const sameEdits = (first: readonly TerrainEditSet[], second: readonly TerrainEditSet[]): boolean =>
  first.length === second.length && first.every((editSet, index) => editSet === second[index])

/** Moves tiles to the edited ground as they load, and again when the edits change. */
export class TerrainEditTiles {
  /** The edits the tiles show, oldest first. */
  editSets: readonly TerrainEditSet[] = []
  /** The edits over each tile scene it was last moved to: other edits changing leave the tile alone. */
  protected readonly shown = new WeakMap<Object3D, readonly TerrainEditSet[]>()
  protected readonly host: TerrainEditHost

  constructor(host: TerrainEditHost) {
    this.host = host
  }

  /** Starts a tile scene that is being prepared for the first time; `apply` then moves its meshes, and `finish` ends it. */
  begin(scene: Object3D, tile: Tile): TileEdits & { heightRange: HeightRangeMeters } {
    // A tile disposed while it was parsing is UNLOADED again and still runs the plugins; its scene is thrown away, and
    // remembering it would keep it alive as long as the tile.
    if ((tile as EditableTile).internal?.loadingState !== TILE_UNLOADED) rememberTileScene(tile, scene)

    const region = tileRegion(tile)
    const editSets = editsOver(region, this.editSets)

    this.shown.set(scene, editSets)

    return { editSets, region, heightRange: { minimumMeters: Infinity, maximumMeters: -Infinity } }
  }

  /** Moves a mesh to the edits; returns whether it changed. Costs nothing without edits. */
  apply(geometry: BufferGeometry, meshToEarth: Matrix4, edits: TileEdits): boolean {
    if (edits.editSets.length === 0 && !geometry.hasAttribute(TERRAIN_SOURCE_POSITION_ATTRIBUTE)) return false

    return applyTerrainEdits(geometry, meshToEarth, edits)
  }

  /**
   * Grows a tile's bounding region to hold ground edited beyond it: 3DTilesRenderer culls and raycasts tiles by that
   * volume. Never shrinks it: the region then still holds the source heights, only a little looser until a reload.
   */
  finish(tile: Tile, heightRange: HeightRangeMeters): void {
    const { boundingVolume, engineData } = tile as EditableTile
    const region = boundingVolume?.region
    const volume = engineData?.boundingVolume
    const ellipsoid = this.host.tiles?.ellipsoid

    if (heightRange.minimumMeters > heightRange.maximumMeters || region === undefined || region.length < 6) return

    if (volume?.setRegionData === undefined || ellipsoid === undefined) return

    if (heightRange.minimumMeters >= region[4]! && heightRange.maximumMeters <= region[5]!) return

    region[4] = Math.min(region[4]!, heightRange.minimumMeters)
    region[5] = Math.max(region[5]!, heightRange.maximumMeters)
    // The region keeps the true heights; the volume bounds the ground as drawn (`EarthTilesRenderer.fitExaggeratedVolume`).
    const { exaggeration = 1 } = this.host
    const [west, south, east, north, minimumHeight, maximumHeight] = region as [number, number, number, number, number, number]

    volume.setRegionData(ellipsoid, west, south, east, north, minimumHeight * exaggeration, maximumHeight * exaggeration)
  }

  /**
   * Shows `editSets` on the loaded tiles, on the main thread: every tile under an edit set that came or went.
   * Tiles that load later take them on load. Returns the number of meshes that changed.
   */
  show(editSets: readonly TerrainEditSet[]): number {
    // A copy: an app may change its array and pass it again.
    this.editSets = [...editSets]
    let changed = 0

    this.host.tiles?.forEachLoadedModel((scene, tile) => {
      changed += this.reapply(scene, tile)
    })

    return changed
  }

  /**
   * Brings a tile scene that finished loading up to edits that changed while its plugins were still processing it (it
   * was not listed as loaded then). Call it on `load-model`. Returns the number of meshes that changed.
   */
  catchUp(scene: Object3D, tile: Tile): number {
    return this.shown.has(scene) ? this.reapply(scene, tile) : 0
  }

  forget(tile: Tile): void {
    forgetTileScene(tile)
  }

  protected reapply(scene: Object3D, tile: Tile): number {
    const shown = this.shown.get(scene)

    if (shown !== undefined && sameEdits(shown, editsOver(tileRegion(tile), this.editSets))) return 0

    const edits = this.begin(scene, tile)
    let changed = 0

    scene.updateMatrix()
    scene.traverse(object => {
      if (!(object instanceof Mesh)) return

      const mesh = object as Mesh

      if (!this.apply(mesh.geometry, this.host.meshToEarth(mesh, scene), edits)) return

      changed++
      this.host.onMeshMoved(mesh, scene, edits.region)
    })
    this.finish(tile, edits.heightRange)

    return changed
  }
}
