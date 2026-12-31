import { Group, Matrix4, type Vector3 } from 'three'
import type { Renderer } from 'three/webgpu'

import { BackgroundCompilationGroup, waitingForFirstDraw } from '../../core/backgroundCompilation.js'
import { screenClipPlane, setScreenClipMask } from '../../core/screenClip.js'
import type { FlatMorphHost } from '../../tiles/FlatMapPlugin.js'
import type { ViewMorph } from '../../view/ViewMorph.js'
import { ViewTilePyramid, tileRowToLatitude } from '../CameraTilePyramid.js'
import { holdTile, refreshTiles, releaseLeases, tilesOverlap, type LeasedTilesOwner } from '../leasedTiles.js'
import type { Lease } from '../RefCountedCache.js'
import type { SymbolFrame } from '../symbols/ScreenSymbols.js'
import type { ExtrusionMesh, MapStyleSummary, TileBucket, TileRequest } from '../worker/types.js'
import { createExtrusionMaterials, type ExtrusionMaterials, type ExtrusionMeshUserData } from './extrusionMaterial.js'
import {
  buildingElevations,
  BuiltTiles,
  collectDataTiles,
  createExtrusionTile,
  ELEVATION_REFRESH_MILLISECONDS,
  ELEVATION_RETRY_MILLISECONDS,
  extrusionTileKey,
  fillUnknownGridPoints,
  growShadow,
  initializeGrid,
  isReady,
  liftBuildings,
  MINIMUM_ELEVATION_METERS,
  PYRAMID_INTERVAL_MILLISECONDS,
  type ExtrusionsInspection,
  type ExtrusionTile,
} from './extrusionTiles.js'
import { BuildingWindows } from './BuildingWindows.js'

export { buildingElevations, extrusionTileKey, fillUnknownGridPoints, type ExtrusionsInspection } from './extrusionTiles.js'

const UNCLIPPED_PLANE = screenClipPlane(null)
/** Buildings this far out of view are kept: a tower's shadow falls into it. */
const SHADOW_MARGIN_METERS = 300

/** What 3D extrusions need from the earth in a frame: the same as labels facing the viewer. */
export interface ExtrusionFrame extends SymbolFrame {
  /** Changes whenever the terrain's drawn tiles change (`Terrain.visibleTilesVersion`): the ground is read again then. */
  terrainVersion: number
  /** Towards the sun in ECEF, or null without an atmosphere (no night then). */
  sunDirection: Vector3 | null
  /** What draws the buildings: another one than before has none of their vertices, and they are processed again. */
  renderer: Renderer | null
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

/** Whether a tile overlaps one of `others` from the same source. @hot */
const overlapsAny = (tile: ExtrusionTile, others: readonly ExtrusionTile[]): boolean => {
  for (let index = 0; index < others.length; index++) {
    const other = others[index]!

    if (other.request.sourceId === tile.request.sourceId && tilesOverlap(tile, other)) return true
  }

  return false
}

/** The pyramid of a style without buildings. Never written. */
const NO_TILES: ViewTilePyramid['tiles'] = []

/**
 * `fill-extrusion` layers as real 3D buildings (MapLibre's 3D buildings), for a map style source. Building tiles come
 * from the camera (`ViewTilePyramid`), never overlapping; each building stands on the lowest terrain under its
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
  /** What `leasedTiles.ts` holds and refreshes the tiles with. */
  protected readonly leased: LeasedTilesOwner<ExtrusionTile> = {
    tiles: this.tiles,
    acquire: request => this.host.acquireExtrusionTile(request),
    place: (tile, bucket) => this.setTileExtrusions(tile, bucket?.extrusions ?? null),
    content: 'buildings',
    advice: 'the tile decodes',
  }

  protected readonly materials: ExtrusionMaterials
  /** The lights in the buildings' windows at night (`MapStyleSource.windowLights`). */
  readonly windows = new BuildingWindows(() => this.requestFrame?.())
  protected requestedKeys = new Set<string>()
  /** The requested tiles not ready yet, and the older ones drawn in their place: scratch of `chooseDrawnTiles`. */
  protected readonly waiting: ExtrusionTile[] = []
  protected readonly standIns: ExtrusionTile[] = []
  protected readonly pyramid = new ViewTilePyramid()
  /** What `requestedKeys` was made from. */
  protected requestedPyramid: ViewTilePyramid['tiles'] | null = null
  protected requestedSummary: MapStyleSummary | null = null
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
  /** The meshes of each processed tile, made when it is first placed: `disposeBuildings` frees them. */
  protected readonly builtTiles = new BuiltTiles()
  protected renderer: Renderer | null = null
  /** The morph the meshes follow (`FlatMorphHost`), from the last frame. */
  view: ViewMorph | null = null

  /** `rebuildTiles` drops every processed building tile and calls `refresh`. */
  constructor(
    host: ExtrusionsHost,
    protected readonly rebuildTiles: () => void,
  ) {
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
    if (this.readingGround) return true

    for (const key of this.requestedKeys) if (this.tiles.get(key)?.loaded !== true) return true

    return false
  }

  /** True while buildings wait for their first ground, or for a new read of it since the terrain changed: each frame reads some. */
  protected get readingGround(): boolean {
    if (this.refreshPending) return true

    for (const key of this.requestedKeys) {
      const tile = this.tiles.get(key)

      if (tile !== undefined && tile.loaded && tile.extrusions !== null && !tile.ready) return true
    }

    return false
  }

  /** Picks the tiles for the camera, reads the terrain under them and sets this frame's heights. Returns true while another frame is needed. */
  update(frame: ExtrusionFrame): boolean {
    this.requestFrame = frame.requestFrame
    this.view = frame.view
    const summary = this.host.summary

    if (this.disposed || summary === null) return false

    this.followRenderer(frame.renderer)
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
    this.windows.update(this.materials, this.tiles.values(), frame.sunDirection)

    const plane = this.host.screenClipPlane ?? UNCLIPPED_PLANE

    setScreenClipMask(this.materials.opaque, plane)
    setScreenClipMask(this.materials.translucent, plane)
    setScreenClipMask(this.materials.depth, plane)
    this.statistics.updateMilliseconds = performance.now() - start

    // A tile still downloading, or waiting to be asked for again, asks for its frame when it arrives.
    return this.pyramidDue || this.readingGround
  }

  /** The building tiles held, drawn or not, for feature queries. */
  get heldTiles(): Iterable<ExtrusionTile> {
    return this.tiles.values()
  }

  /** The style loaded or its sources changed: asks for a frame, which picks tiles again. */
  summaryChanged(): void {
    this.tilesChanged = true
    this.requestFrame?.()
  }

  /** Processes again the held tiles `matches` selects (their style, data or feature-state changed). Each keeps drawing until the new one arrives. */
  refresh(matches: (request: TileRequest) => boolean): void {
    refreshTiles(this.leased, matches)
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
    const pyramid = layers.length === 0 ? NO_TILES : this.followPyramid(frame)

    if (pyramid === this.requestedPyramid && summary === this.requestedSummary && !this.tilesChanged) return

    this.requestedPyramid = pyramid
    this.requestedSummary = summary
    const requested = new Set<string>()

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

    this.requestedKeys = requested
    this.statistics.tilesRequested = requested.size
  }

  /** The camera's tiles, a margin around the view included for the shadows that reach into it. */
  protected followPyramid(frame: ExtrusionFrame): ViewTilePyramid['tiles'] {
    return this.pyramid.follow({
      camera: frame.camera,
      widthPixels: frame.widthPixels,
      heightPixels: frame.heightPixels,
      view: frame.view,
      maximumZoom: this.host.maximumZoom,
      groundHeightMeters: frame.centerHeightMeters,
      marginMeters: SHADOW_MARGIN_METERS,
    }).tiles
  }

  protected addTile(key: string, request: TileRequest): void {
    holdTile(this.leased, createExtrusionTile(key, request, this.host.acquireExtrusionTile(request)))
  }

  /** Puts a tile's (new) buildings in place. A refresh keeps the terrain grid already read: the ground has not moved. */
  protected setTileExtrusions(tile: ExtrusionTile, extrusions: ExtrusionMesh | null): void {
    this.removeBuildings(tile)
    tile.extrusions = extrusions
    tile.loaded = true
    this.tilesChanged = true
    this.requestFrame?.()
    if (extrusions === null) return

    if (tile.gridCells === 0) initializeGrid(tile)

    tile.buildings = this.builtTiles.take(tile.request, extrusions, this.materials, this)
    this.object.add(tile.buildings.group)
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
   * Whether a read tile's grid is read again now that the terrain changed: in full, or first its unknown points (a retry).
   *
   * @hot
   */
  protected startsGridPass(tile: ExtrusionTile, frame: ExtrusionFrame): boolean {
    // The same drawn tiles give the same heights, and leave the same points unknown.
    if (tile.gridTerrainVersion === frame.terrainVersion) return false

    this.refreshPending = true

    // Retries of unknown points (every 500 ms) never put off the full refresh.
    if (frame.timeMilliseconds - tile.gridRefreshedAt >= ELEVATION_REFRESH_MILLISECONDS) tile.gridRetry = false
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
    for (let index = 0; index < tile.grid.length; index++) if (Number.isNaN(tile.grid[index]!)) tile.gridUnknown++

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

    if (extrusions === null || tile.buildings === null) return

    const grid = fillUnknownGridPoints(tile.grid, tile.gridCells) ?? new Float64Array(tile.grid.length)
    const elevations = buildingElevations(grid, tile.gridCells, extrusions.buildingBounds)

    if (liftBuildings(tile, elevations, force)) this.requestFrame?.()
  }

  /**
   * Draws the requested tiles that are ready, and keeps drawing older tiles that overlap a requested tile not ready
   * yet (its parent, children, or itself at another zoom); a ready tile under one of those waits with it, so the two
   * never draw the same building twice. Releases the rest.
   */
  protected chooseDrawnTiles(): void {
    this.waiting.length = 0
    this.standIns.length = 0

    for (const key of this.requestedKeys) {
      const tile = this.tiles.get(key)

      if (tile !== undefined && !isReady(tile)) this.waiting.push(tile)
    }

    this.releaseUnneededTiles()
    let drawnCount = 0
    let buildings = 0

    for (const tile of this.tiles.values()) {
      const drawn = this.requestedKeys.has(tile.key) ? isReady(tile) && !overlapsAny(tile, this.standIns) : true

      tile.drawn = drawn
      if (tile.buildings !== null) tile.buildings.group.visible = drawn

      if (drawn) {
        drawnCount++
        buildings += (tile.extrusions?.buildingVertexStarts.length ?? 1) - 1
      }
    }

    this.statistics.tilesDrawn = drawnCount
    this.statistics.buildings = buildings
    // Held past this pass, they would keep released tiles in memory.
    this.waiting.length = 0
    this.standIns.length = 0
  }

  /** Releases the tiles not requested, except those standing in for a requested tile still loading: `standIns` takes them. */
  protected releaseUnneededTiles(): void {
    for (const tile of this.tiles.values()) {
      if (this.requestedKeys.has(tile.key)) continue

      if (isReady(tile) && tile.drawn && overlapsAny(tile, this.waiting)) {
        this.standIns.push(tile)
        continue
      }

      this.releaseTile(tile)
      this.tiles.delete(tile.key)
    }
  }

  /**
   * Heights between zooms and opacities for the camera's zoom.
   *
   * @hot
   */
  protected setDrawState(cameraZoom: number): void {
    const layerOpacity = this.host.opacity
    // The bounds are those on the globe, not on the flat map or on the way to it. Until the first draw nothing is left
    // out: it compiles the shader, and `waitingForFirstCompile` would wait for good for tiles that are out of view.
    const culled = this.compilationGroup.drawn && (this.view === null || this.view.morph === 0)

    for (const tile of this.tiles.values()) {
      if (!tile.drawn || tile.buildings === null) continue

      const factor = Math.min(1, Math.max(0, cameraZoom - tile.request.zoom))

      growShadow(tile.buildings, factor)

      for (const layer of tile.buildings.layers) {
        const opacity = (layer.opacity + (layer.nextZoomOpacity - layer.opacity) * factor) * layerOpacity
        const translucent = opacity < 1

        layer.color.material = translucent ? this.materials.translucent : this.materials.opaque
        layer.color.frustumCulled = layer.depth.frustumCulled = culled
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

  /** Takes a tile's buildings out of the scene. Their meshes stay with the processed tile, for when it is held again. */
  protected removeBuildings(tile: ExtrusionTile): void {
    if (tile.buildings !== null) this.object.remove(tile.buildings.group)

    tile.buildings = null
  }

  protected releaseTile(tile: ExtrusionTile): void {
    this.removeBuildings(tile)
    releaseLeases(tile)
  }

  /** The processed tile left the cache: frees the meshes made of it. */
  disposeBuildings(extrusions: ExtrusionMesh | null): void {
    if (extrusions !== null) this.builtTiles.dispose(extrusions)
  }

  /** The page keeps no vertices once they are uploaded: another renderer waits for the tiles to be processed again. */
  protected followRenderer(renderer: Renderer | null): void {
    const previous = this.renderer

    if (previous === renderer) return

    this.renderer = renderer
    if (previous === null) return

    for (const tile of this.tiles.values()) this.releaseTile(tile)

    this.tiles.clear()
    this.rebuildTiles()
    // Asked for again as new tiles, so one that fails is retried; `pyramidDue` outlasts a morph under way.
    this.requestedPyramid = null
    this.pyramidDue = true
    this.tilesChanged = true
  }
}
