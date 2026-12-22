// Shows an app's terrain edits on the terrain's tiles, for `FlatMapPlugin`.
import type { Tile } from '3d-tiles-renderer'
import { Mesh, type BufferGeometry, type Matrix4, type Object3D } from 'three'

import type { GeographicBoundsRadians, TerrainEditSet } from '../core/terrainEdits.js'
import { applyTerrainEdits, type HeightRangeMeters, type TileEdits } from './terrainEditApplication.js'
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

/** Moves tiles to the edited ground as they load, and again when the edits change. */
export class TerrainEditTiles {
  /** The edits the tiles show, oldest first. */
  editSets: readonly TerrainEditSet[] = []
  /** The edits each tile scene was last moved to, to catch up scenes still loading when they changed. */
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

    this.shown.set(scene, this.editSets)

    return { editSets: this.editSets, region: tileRegion(tile), heightRange: { minimumMeters: Infinity, maximumMeters: -Infinity } }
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
    volume.setRegionData(ellipsoid, ...region)
  }

  /**
   * Shows `editSets` on the loaded tiles, on the main thread: every tile whose region overlaps an edit set, old or new.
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
    const shown = this.shown.get(scene)

    return shown === undefined || shown === this.editSets ? 0 : this.reapply(scene, tile)
  }

  forget(tile: Tile): void {
    forgetTileScene(tile)
  }

  protected reapply(scene: Object3D, tile: Tile): number {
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
