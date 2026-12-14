import { Group, Matrix4, type Vector3 } from 'three'

import { BackgroundCompilationGroup, waitingForFirstDraw } from '../../core/backgroundCompilation.js'
import { screenClipPlane, setScreenClipMask } from '../../core/screenClip.js'
import type { FlatMorphHost } from '../../tiles/FlatMapPlugin.js'
import type { ViewMorph } from '../../view/ViewMorph.js'
import { computeViewTilePyramid, tileRowToLatitude } from '../CameraTilePyramid.js'
import type { Lease } from '../RefCountedCache.js'
import type { SymbolFrame } from '../symbols/ScreenSymbols.js'
import type { ExtrusionMesh, MapStyleSummary, TileBucket, TileRequest } from '../worker/types.js'
import { createExtrusionMaterials, type ExtrusionMaterials, type ExtrusionMeshUserData } from './extrusionMaterial.js'
import {
  buildingElevations,
  buildTileGroup,
  collectDataTiles,
  createExtrusionTile,
  ELEVATION_REFRESH_MILLISECONDS,
  ELEVATION_RETRY_MILLISECONDS,
  ELEVATION_TOLERANCE_METERS,
  extrusionTileKey,
  fillUnknownGridPoints,
  initializeGrid,
  isReady,
  MINIMUM_ELEVATION_METERS,
  overlaps,
  PYRAMID_INTERVAL_MILLISECONDS,
  type ExtrusionTile,
} from './extrusionTiles.js'

export { buildingElevations, extrusionTileKey, fillUnknownGridPoints } from './extrusionTiles.js'

const UNCLIPPED_PLANE = screenClipPlane(null)

/** What 3D extrusions need from the earth in a frame: the same as labels facing the viewer. */
export interface ExtrusionFrame extends SymbolFrame {
  /** Changes whenever the terrain's drawn tiles change (`Terrain.visibleTilesVersion`): the ground is read again then. */
  terrainVersion: number
}

/** What `Extrusions` needs from its map style overlay. */
export interface ExtrusionsHost {
  readonly summary: MapStyleSummary | null
  /** Deepest zoom tiles are built at (the overlay's `maximumZoom`). */
  readonly maximumZoom: number
  /** The imagery layer's opacity: buildings fade with it. */
  readonly opacity: number
  /** The part of the canvas the imagery layer keeps (`Imagery.screenClip`): buildings are clipped with it. Default: all of it. */
  readonly screenClipPlane?: Vector3
  /** Locks a processed building tile in the overlay's tile cache. */
  acquireExtrusionTile(request: TileRequest): Lease<{ bucket: TileBucket }>
}

export interface ExtrusionsInspection {
  /** Building tiles the camera asks for, and those drawn (ready ones, plus older ones standing in for tiles still loading). */
  tilesRequested: number
  tilesDrawn: number
  /** Buildings in drawn tiles. */
  buildings: number
  /** Terrain height reads still to do: for buildings not yet shown, and for buildings re-reading the ground since the terrain changed (finer tiles, exaggeration). */
  elevationsPending: number
  /** Main-thread time of the last frame's update (choosing tiles, reading terrain, heights), in milliseconds. */
  updateMilliseconds: number
}

/**
 * `fill-extrusion` layers as real 3D buildings (MapLibre's 3D buildings), for a map style source. Building tiles come
 * from the camera (`computeViewTilePyramid`), never overlapping; each building stands on the lowest terrain under its
 * footprint, heights follow the camera's zoom, and the meshes morph to the flat map with the terrain. Lit and hazed
 * like the ground; translucent layers draw a depth pass first, as MapLibre. The 3d-buildings skill explains the rest.
 */
export class Extrusions implements FlatMorphHost {
  /** Add it to the scene under the earth: holds one group per drawn tile. `Terrain` adds it. */
  readonly object = new Group()
  /** The buildings' materials, compiled in the background until one of them has been drawn. */
  protected readonly compilationGroup = new BackgroundCompilationGroup()
  protected readonly host: ExtrusionsHost
  protected readonly tiles = new Map<string, ExtrusionTile>()
  protected readonly materials: ExtrusionMaterials
  protected requestedKeys = new Set<string>()
  protected lastPyramidMilliseconds = -Infinity
  protected pyramidDue = true
  /** Some standing buildings wait to read the ground again since the terrain changed: frames are asked for until they do. */
  protected refreshPending = false
  protected tilesChanged = true
  protected statistics: ExtrusionsInspection = { tilesRequested: 0, tilesDrawn: 0, buildings: 0, elevationsPending: 0, updateMilliseconds: 0 }
  protected disposed = false
  protected readonly lastCameraMatrix = new Matrix4()
  protected readonly lastProjectionMatrix = new Matrix4()
  protected requestFrame: (() => void) | null = null
  /** The morph the meshes follow (`FlatMorphHost`), from the last frame. */
  view: ViewMorph | null = null

  constructor(host: ExtrusionsHost) {
    this.host = host
    this.materials = createExtrusionMaterials(
      {
        get value() {
          return host.screenClipPlane ?? UNCLIPPED_PLANE
        },
      },
      this.compilationGroup,
    )
    this.object.name = 'MapStyleExtrusions'
    this.object.matrixAutoUpdate = false
  }

  /** The object placing ECEF in the scene (`FlatMorphHost`): the extrusions' own group, under the earth. */
  get frame(): Group {
    return this.object
  }

  inspect(): ExtrusionsInspection {
    return { ...this.statistics }
  }

  /**
   * True while buildings are shown whose shaders have not been drawn once: they compile in the background from this
   * frame's render. `Terrain.waitingForFirstCompile` reads it, for an earth whose renderer compiles in the background.
   */
  get waitingForFirstCompile(): boolean {
    return waitingForFirstDraw(this.compilationGroup, this.object)
  }

  /** True while building tiles the camera asks for are still being processed, or wait for the terrain under them (first read or a re-read after the terrain changed). */
  get loading(): boolean {
    // Buildings reading the ground again since the terrain changed are still settling.
    if (this.refreshPending) return true

    for (const key of this.requestedKeys) {
      const tile = this.tiles.get(key)

      if (tile === undefined || !tile.loaded || (tile.extrusions !== null && !tile.ready)) return true
    }

    return false
  }

  /** Picks the tiles for the camera, reads the terrain under them and sets this frame's heights. Returns true while another frame is needed. */
  update(frame: ExtrusionFrame): boolean {
    this.requestFrame = frame.requestFrame
    this.view = frame.view
    const summary = this.host.summary

    if (this.disposed || summary === null) return false

    const start = performance.now()
    const { camera, view, timeMilliseconds } = frame

    camera.updateMatrixWorld()
    if (!this.lastCameraMatrix.equals(camera.matrixWorld) || !this.lastProjectionMatrix.equals(camera.projectionMatrix)) {
      this.lastCameraMatrix.copy(camera.matrixWorld)
      this.lastProjectionMatrix.copy(camera.projectionMatrix)
      this.pyramidDue = true
    }

    // The morph moves the ground between two projections: the tiles of either end stay until it settles.
    const morphing = view.transitioning || (view.morph > 0 && view.morph < 1)
    const sincePyramid = timeMilliseconds - this.lastPyramidMilliseconds

    if (!morphing && ((this.pyramidDue && sincePyramid >= PYRAMID_INTERVAL_MILLISECONDS) || this.tilesChanged || sincePyramid > 1000)) {
      this.requestTiles(frame, summary)
      this.lastPyramidMilliseconds = timeMilliseconds
      this.pyramidDue = false
    }

    this.tilesChanged = false
    this.readElevations(frame)
    this.chooseDrawnTiles()
    this.setDrawState(frame.zoom)
    const plane = this.host.screenClipPlane ?? UNCLIPPED_PLANE

    setScreenClipMask(this.materials.opaque, plane)
    setScreenClipMask(this.materials.translucent, plane)
    setScreenClipMask(this.materials.depth, plane)
    this.statistics.updateMilliseconds = performance.now() - start

    // Buildings waiting for their first ground, or to read it again since the terrain changed (both `loading`), ask for
    // frames; retries of points with no terrain under them ride on frames drawn anyway.
    return this.pyramidDue || this.loading
  }

  /** The style loaded or its sources changed: asks for a frame, which picks tiles again. */
  summaryChanged(): void {
    this.tilesChanged = true
    this.requestFrame?.()
  }

  /** Processes again the held tiles `matches` selects (their style, data or feature-state changed). Each keeps drawing until the new one arrives. */
  refresh(matches: (request: TileRequest) => boolean): void {
    for (const tile of this.tiles.values()) {
      if (!matches(tile.request)) continue

      tile.refresh?.release()
      const refresh = this.host.acquireExtrusionTile(tile.request)

      tile.refresh = refresh
      refresh.promise.then(
        ({ bucket }) => {
          if (tile.refresh !== refresh || this.tiles.get(tile.key) !== tile) return

          tile.lease.release()
          tile.lease = refresh
          tile.refresh = null
          this.setTileExtrusions(tile, bucket.extrusions ?? null)
        },
        () => {
          if (tile.refresh === refresh) tile.refresh = null

          refresh.release()
        },
      )
    }
  }

  dispose(): void {
    this.disposed = true
    for (const tile of this.tiles.values()) this.releaseTile(tile)

    this.tiles.clear()
    this.materials.opaque.dispose()
    this.materials.translucent.dispose()
    this.materials.depth.dispose()
    this.object.removeFromParent()
  }

  /**
   * Asks for the building tiles of the camera's pyramid, keeping tiles already held. Past a source's maximum zoom
   * several pyramid tiles share one data tile: it is asked for once, at the deepest of their zooms.
   */
  protected requestTiles(frame: ExtrusionFrame, summary: MapStyleSummary): void {
    const layers = summary.extrusionLayers ?? []
    const requested = new Set<string>()

    if (layers.length > 0) {
      const pyramid = computeViewTilePyramid({
        camera: frame.camera,
        widthPixels: frame.widthPixels,
        heightPixels: frame.heightPixels,
        view: frame.view,
        maximumZoom: this.host.maximumZoom,
        groundHeightMeters: frame.centerHeightMeters,
      })

      for (const source of summary.sources) {
        const sourceLayers = layers.filter(layer => layer.source === source.id)

        if (sourceLayers.length === 0 || (source.type !== undefined && source.type !== 'vector')) continue

        const dataTiles = collectDataTiles(pyramid, source, sourceLayers)

        for (const request of dataTiles.values()) {
          const key = extrusionTileKey(request)

          requested.add(key)
          if (!this.tiles.has(key)) this.addTile(key, request)
        }
      }
    }

    this.requestedKeys = requested
    this.statistics.tilesRequested = requested.size
  }

  protected addTile(key: string, request: TileRequest): void {
    const lease = this.host.acquireExtrusionTile(request)
    const tile = createExtrusionTile(key, request, lease)

    this.tiles.set(key, tile)
    lease.promise.then(
      ({ bucket }) => {
        if (this.tiles.get(key) !== tile || tile.lease !== lease) return

        this.setTileExtrusions(tile, bucket.extrusions ?? null)
      },
      error => {
        if (this.tiles.get(key) !== tile || tile.lease !== lease || (error as Error | undefined)?.name === 'AbortError') return

        console.warn(
          `MapStyleSource: buildings of tile ${request.z}/${request.x}/${request.y} could not be processed (${(error as Error).message}). Check that the tile decodes; it is retried when it comes back into view.`,
        )
        this.setTileExtrusions(tile, null)
      },
    )
  }

  /** Puts a tile's (new) buildings in place. A refresh keeps the terrain grid already read: the ground has not moved. */
  protected setTileExtrusions(tile: ExtrusionTile, extrusions: ExtrusionMesh | null): void {
    this.disposeMeshes(tile)
    tile.extrusions = extrusions
    tile.loaded = true
    this.tilesChanged = true
    this.requestFrame?.()
    if (extrusions === null) return

    if (tile.gridCells === 0) initializeGrid(tile)

    const group = buildTileGroup(tile, extrusions, this.materials, this)

    tile.group = group
    this.object.add(group)
    // New buildings at the same place (a refresh): lift them as the old ones were, at once.
    if (tile.ready) this.writeElevations(tile, true)
  }

  /**
   * Reads the terrain under the tiles waiting for it, within the frame's budget: tiles never read first, then full
   * passes, then retries; requested tiles before others, passes under way before new ones.
   */
  protected readElevations(frame: ExtrusionFrame): void {
    const start = performance.now()
    let pending = 0

    this.refreshPending = false
    const due = this.collectDueTiles(frame)

    // Buildings not shown yet first, then full passes over the ground (it changed) before retries of points with no
    // terrain under them (off the screen, often: they must not starve the rest).
    due.sort(
      (first, second) =>
        Number(first.ready) - Number(second.ready) ||
        Number(first.gridRetry) - Number(second.gridRetry) ||
        Number(this.requestedKeys.has(second.key)) - Number(this.requestedKeys.has(first.key)) ||
        second.gridCursor - first.gridCursor ||
        second.request.z - first.request.z,
    )
    for (const tile of due) {
      const total = (tile.gridCells + 1) ** 2

      this.readGrid(tile, frame, start)
      if (tile.gridCursor < total) {
        if (!tile.ready || !tile.gridRetry) pending += total - tile.gridCursor

        continue
      }

      this.finishGridPass(tile, frame.timeMilliseconds)
    }

    this.statistics.elevationsPending = pending
  }

  /** The tiles whose terrain is to be read this frame: passes under way, first reads, refreshes and retries. */
  protected collectDueTiles(frame: ExtrusionFrame): ExtrusionTile[] {
    const due: ExtrusionTile[] = []

    for (const tile of this.tiles.values()) {
      // Tiles kept only until their replacement is ready are not read again.
      if (tile.extrusions === null || (tile.ready && !this.requestedKeys.has(tile.key))) continue

      if (tile.gridCursor > 0 || !Number.isFinite(tile.gridReadAt)) {
        if (tile.ready) this.refreshPending = true

        due.push(tile)
        continue
      }

      if (this.startsGridPass(tile, frame)) due.push(tile)
    }

    return due
  }

  /**
   * Whether a read tile's grid is read again now: in full once the terrain changed, or its unknown points (a retry).
   *
   * @hot
   */
  protected startsGridPass(tile: ExtrusionTile, frame: ExtrusionFrame): boolean {
    // Retries of unknown points (every 500 ms) never put off the full refresh, once the terrain has changed.
    const terrainChanged = tile.gridTerrainVersion !== frame.terrainVersion

    if (terrainChanged) this.refreshPending = true

    if (terrainChanged && frame.timeMilliseconds - tile.gridRefreshedAt >= ELEVATION_REFRESH_MILLISECONDS) tile.gridRetry = false
    else if (frame.timeMilliseconds - tile.gridReadAt >= ELEVATION_RETRY_MILLISECONDS && tile.gridUnknown > 0) tile.gridRetry = true
    else return false

    return true
  }

  /**
   * Reads the tile's next grid points within the frame's budget (counted from `start`).
   *
   * @hot
   */
  protected readGrid(tile: ExtrusionTile, frame: ExtrusionFrame, start: number): void {
    const sample = frame.sampleTerrainElevation
    const budget = frame.elevationBudget
    const side = tile.gridCells + 1
    const total = side * side

    if (sample === null) {
      tile.grid.fill(0)
      tile.gridCursor = total
    }

    if (tile.gridCursor === 0 && !tile.gridRetry) tile.gridPassTerrainVersion = frame.terrainVersion

    while (tile.gridCursor < total) {
      if (budget.remaining <= 0 || performance.now() - start > budget.milliseconds) break

      const index = tile.gridCursor++

      if (tile.gridRetry && !Number.isNaN(tile.grid[index]!)) continue

      const column = index % side
      const row = Math.floor(index / side)
      const count = 2 ** tile.request.z
      const longitude = ((tile.request.x + column / tile.gridCells) / count) * 2 * Math.PI - Math.PI
      const latitude = tileRowToLatitude(tile.request.y + row / tile.gridCells, tile.request.z)
      const height = sample!(longitude, latitude)

      budget.remaining--
      tile.grid[index] = height === null ? Number.NaN : Math.max(MINIMUM_ELEVATION_METERS, height)
    }
  }

  /**
   * A pass over the tile's grid is done: counts the points still unknown and lifts the buildings when the grid changed.
   *
   * @hot
   */
  protected finishGridPass(tile: ExtrusionTile, timeMilliseconds: number): void {
    tile.gridCursor = 0
    tile.gridReadAt = timeMilliseconds
    if (!tile.gridRetry) {
      tile.gridRefreshedAt = timeMilliseconds
      tile.gridTerrainVersion = tile.gridPassTerrainVersion
    }

    const previousUnknown = tile.gridUnknown

    tile.gridUnknown = 0
    for (const height of tile.grid) if (Number.isNaN(height)) tile.gridUnknown++

    // Unknown points take their nearest known neighbour (or 0) and are read again soon. A retry that made none known
    // leaves the grid as already written, so the fill and the elevation pass are skipped.
    if (!tile.gridRetry || tile.gridUnknown !== previousUnknown) this.writeElevations(tile, false)

    if (!tile.ready) {
      tile.ready = true
      this.tilesChanged = true
    }
  }

  /** Writes each building's elevation from the grid; `force` uploads them even when none changed. */
  protected writeElevations(tile: ExtrusionTile, force: boolean): void {
    const extrusions = tile.extrusions
    const attributes = tile.attributes

    if (extrusions === null || attributes === null) return

    const grid = fillUnknownGridPoints(tile.grid, tile.gridCells) ?? new Float64Array(tile.grid.length)
    const elevations = buildingElevations(grid, tile.gridCells, extrusions.buildingBounds)
    const array = attributes.elevation.array as Float32Array
    const starts = extrusions.buildingVertexStarts
    let changed = force

    for (let building = 0; building < elevations.length; building++) {
      const elevation = elevations[building]!
      const first = starts[building]!

      if (!changed && Math.abs(array[first]! - elevation) < ELEVATION_TOLERANCE_METERS) continue

      changed = true
      array.fill(elevation, first, starts[building + 1]!)
    }

    if (changed) {
      attributes.elevation.needsUpdate = true
      this.requestFrame?.()
    }
  }

  /**
   * Draws the requested tiles that are ready, and keeps drawing older tiles that overlap a requested tile not ready
   * yet (its parent, children, or itself at another zoom); a ready tile under one of those waits with it, so the two
   * never draw the same building twice. Releases the rest.
   */
  protected chooseDrawnTiles(): void {
    const waiting: ExtrusionTile[] = []

    for (const key of this.requestedKeys) {
      const tile = this.tiles.get(key)

      if (tile !== undefined && !isReady(tile)) waiting.push(tile)
    }

    const kept = this.releaseUnneededTiles(waiting)
    let drawnCount = 0
    let buildings = 0

    for (const [key, tile] of this.tiles) {
      const drawn = this.requestedKeys.has(key)
        ? isReady(tile) && !kept.some(other => other.request.sourceId === tile.request.sourceId && overlaps(tile, other))
        : true

      tile.drawn = drawn
      if (tile.group !== null) tile.group.visible = drawn && tile.extrusions !== null

      if (drawn) {
        drawnCount++
        buildings += (tile.extrusions?.buildingVertexStarts.length ?? 1) - 1
      }
    }

    this.statistics.tilesDrawn = drawnCount
    this.statistics.buildings = buildings
  }

  /** Releases the tiles not requested, except those standing in for a requested tile still loading: returns the ones kept. */
  protected releaseUnneededTiles(waiting: readonly ExtrusionTile[]): ExtrusionTile[] {
    const kept: ExtrusionTile[] = []

    for (const [key, tile] of this.tiles) {
      if (this.requestedKeys.has(key)) continue

      const keep = isReady(tile) && tile.drawn && waiting.some(other => other.request.sourceId === tile.request.sourceId && overlaps(tile, other))

      if (keep) {
        kept.push(tile)
        continue
      }

      this.releaseTile(tile)
      this.tiles.delete(key)
    }

    return kept
  }

  /**
   * Heights between zooms and opacities for the camera's zoom.
   *
   * @hot
   */
  protected setDrawState(cameraZoom: number): void {
    const layerOpacity = this.host.opacity

    for (const tile of this.tiles.values()) {
      if (!tile.drawn || tile.group === null) continue

      const factor = Math.min(1, Math.max(0, cameraZoom - tile.request.zoom))

      for (const layer of tile.layers) {
        const opacity = (layer.opacity + (layer.nextZoomOpacity - layer.opacity) * factor) * layerOpacity
        const translucent = opacity < 1

        layer.color.material = translucent ? this.materials.translucent : this.materials.opaque
        layer.color.visible = opacity > 0
        layer.depth.visible = translucent && opacity > 0
        const colorData = layer.color.userData as ExtrusionMeshUserData

        colorData.extrusionZoomFactor = factor
        colorData.extrusionOpacity = opacity
        const depthData = layer.depth.userData as ExtrusionMeshUserData

        depthData.extrusionZoomFactor = factor
        depthData.extrusionOpacity = opacity
      }
    }
  }

  protected disposeMeshes(tile: ExtrusionTile): void {
    if (tile.group !== null) {
      this.object.remove(tile.group)
      // Each mesh draws its own instanced copy of the layer's geometry (world copies on the flat map).
      for (const layer of tile.layers) {
        layer.color.geometry.dispose()
        layer.depth.geometry.dispose()
      }
    }

    tile.group = null
    tile.layers = []
    tile.attributes = null
  }

  protected releaseTile(tile: ExtrusionTile): void {
    tile.lease.release()
    tile.refresh?.release()
    tile.refresh = null
    this.disposeMeshes(tile)
  }
}
