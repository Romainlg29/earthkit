import { Group, Matrix4, Vector2, type Mesh } from 'three'
import type { MeshBasicNodeMaterial } from 'three/webgpu'

import { BackgroundCompilationGroup, waitingForFirstDraw } from '../../core/backgroundCompilation.js'
import { screenClipPlane, setScreenClipMask } from '../../core/screenClip.js'
import type { SymbolEffectDefinition, SymbolEffectRegistry } from '../../plugins/symbolEffects.js'
import { computeViewTilePyramid } from '../CameraTilePyramid.js'
import type { MapStyleSummary, ScreenLabelHit, SymbolMesh, TileRequest } from '../worker/types.js'
import { LabelProjector } from './LabelProjector.js'
import { getScreenLabels, hitScreenLabels, type ScreenLabelInspection } from './screenLabels.js'
import { SymbolEffectMaterials } from './SymbolEffectMaterials.js'
import { createSymbolMaterial, createSymbolTileMesh, SymbolStateTexture, type SymbolMeshUserData } from './symbolMaterial.js'
import { SymbolPlacement } from './SymbolPlacement.js'
import { writeSymbolState } from './symbolStateWriter.js'
import type { ScreenSymbolsHost, ScreenSymbolsInspection, SymbolFrame } from './screenSymbolTypes.js'
import { createSymbolTile, fillTileSymbols, overlaps, symbolTileRequests, type LabelCandidate, type SymbolTile } from './symbolTiles.js'
import { TerrainOcclusion } from './TerrainOcclusion.js'

export type { ScreenLabelInspection } from './screenLabels.js'
export type { ScreenSymbolsHost, ScreenSymbolsInspection, SymbolFrame } from './screenSymbolTypes.js'
export { splitSymbolDrawRuns } from './SymbolEffectMaterials.js'
export { symbolTileKey } from './symbolTiles.js'
export { rayHitsTerrain } from './TerrainOcclusion.js'

const UNCLIPPED_PLANE = screenClipPlane(null)

/** Between two placements while the camera moves; positions follow every frame. */
const PLACEMENT_INTERVAL_MILLISECONDS = 100
/** While idle, labels are still re-projected this often, to follow terrain that loaded finer. */
const IDLE_PASS_INTERVAL_MILLISECONDS = 1000
/** While the camera is still, tiles are chosen again this often. */
const PYRAMID_REFRESH_MILLISECONDS = 1000
/** What placement places while the view morphs: nothing. Never written. */
const NO_CANDIDATES: LabelCandidate[] = []

/**
 * The labels of one map style source that face the viewer (MapLibre's symbols), drawn over the terrain at constant
 * size. Tiles come from a camera-driven pyramid (`computeCameraTilePyramid`), so labels do not repeat or vanish at
 * terrain level seams. Each frame, anchors are lifted onto the terrain, projected, culled behind the horizon, and
 * placed a few times a second in one collision grid for the whole screen (`SymbolPlacement`), then fade in and out.
 * One draw per tile; the vertex shader moves glyphs to their label's screen position from a state texture.
 *
 * Hidden while the view morphs between the globe and the flat map; shown on both.
 */
export class ScreenSymbols {
  /** Add it to the scene: holds one mesh per drawn tile. `Terrain` adds it under the earth. */
  readonly object = new Group()
  /** The label materials (effects' included), compiled in the background until one of them has been drawn. */
  protected readonly compilationGroup = new BackgroundCompilationGroup()
  protected readonly host: ScreenSymbolsHost
  protected readonly tiles = new Map<string, SymbolTile>()
  protected readonly placement: SymbolPlacement
  protected readonly state = new SymbolStateTexture()
  /** Per line label glyph: screen position and angle. */
  protected readonly glyphState = new SymbolStateTexture()
  protected readonly viewportPixels = { value: new Vector2(1, 1) }
  protected readonly luminance = { value: 1 }
  protected readonly material: MeshBasicNodeMaterial
  /** Symbol effects from plugins (`earth.symbolEffects`), and one material per effect in use. */
  protected readonly effects: SymbolEffectMaterials
  /** Lifts, projects and lays out the labels each frame. */
  protected readonly projector = new LabelProjector()
  /** Hides labels behind terrain at each placement. */
  protected readonly occlusion = new TerrainOcclusion()
  protected requestedKeys = new Set<string>()
  protected lastPyramidMilliseconds = -Infinity
  protected lastPlacementMilliseconds = -Infinity
  /** Something changed since the last placement: tiles, heights, the camera. */
  protected placementDue = true
  /** Requested tiles still loading, while `chooseDrawnTiles` runs (emptied after). */
  protected readonly waitingTiles: SymbolTile[] = []
  /** The labels projected this frame, reused (emptied when the frame ends). */
  protected readonly frameCandidates: LabelCandidate[] = []
  /** Whether an opacity was still changing after the last frame. */
  protected fading = false
  protected wasMorphing = false
  /** The camera moved since the tiles were last chosen. */
  protected pyramidDue = true
  protected lastPassMilliseconds = -Infinity
  protected tilesChanged = true
  protected statistics: ScreenSymbolsInspection = {
    tilesRequested: 0,
    tilesDrawn: 0,
    labels: 0,
    labelsShown: 0,
    labelsCollided: 0,
    labelsOccluded: 0,
    placementMilliseconds: 0,
    elevationsPending: 0,
  }

  protected disposed = false
  protected readonly lastCameraMatrix = new Matrix4()
  protected readonly lastProjectionMatrix = new Matrix4()
  /** The last frame's `requestFrame`: a tile that arrives between frames asks for one. */
  protected requestFrame: (() => void) | null = null

  constructor(host: ScreenSymbolsHost, { fadeDurationSeconds = 0.3 }: { fadeDurationSeconds?: number } = {}) {
    this.host = host
    this.placement = new SymbolPlacement({ fadeDurationSeconds })
    this.material = this.createMaterial(null)
    this.effects = new SymbolEffectMaterials({
      standard: this.material,
      createMaterial: effect => this.createMaterial(effect),
      mapStyle: () => host.mapStyle,
    })
    this.object.name = 'MapStyleSymbols'
    this.object.matrixAutoUpdate = false
    this.object.raycast = () => {}
  }

  /** The symbol material, plain (`effect` null) or with a symbol effect's shading. */
  protected createMaterial(effect: SymbolEffectDefinition | null): MeshBasicNodeMaterial {
    const host = this.host

    return createSymbolMaterial({
      atlas: host.glyphAtlas,
      imageAtlas: host.imageAtlas,
      state: this.state,
      glyphState: this.glyphState,
      viewportPixels: this.viewportPixels,
      luminance: this.luminance,
      opacity: {
        get value() {
          return host.opacity
        },
      },
      effect,
      clipPlane: {
        get value() {
          return host.screenClipPlane ?? UNCLIPPED_PLANE
        },
      },
      compilationGroup: this.compilationGroup,
    })
  }

  inspect(): ScreenSymbolsInspection {
    return { ...this.statistics }
  }

  /**
   * The labels shown on the screen whose box meets this screen box (CSS pixels: left, top, right, bottom, widened
   * by `tolerancePixels`), top style layer first, as feature query hits.
   */
  hitScreenLabels(box: readonly [number, number, number, number], tolerancePixels = 0): ScreenLabelHit[] {
    return hitScreenLabels(this.tiles.values(), box, tolerancePixels)
  }

  /**
   * The labels on the screen as of the last frame (fading in or shown): text (`key` without its layer), anchor and
   * collision box in CSS pixels, opacity. For tests and devtools.
   */
  getScreenLabels(): ScreenLabelInspection[] {
    return getScreenLabels(this.tiles.values())
  }

  /**
   * True while labels are shown whose shader has not been drawn once: it compiles in the background from this frame's
   * render. `Terrain.waitingForFirstCompile` reads it, for an earth whose renderer compiles in the background.
   */
  get waitingForFirstCompile(): boolean {
    return waitingForFirstDraw(this.compilationGroup, this.object)
  }

  /** True while symbol tiles the camera asks for are still being processed. */
  get loading(): boolean {
    for (const key of this.requestedKeys) if (this.tiles.get(key)?.loaded !== true) return true

    return false
  }

  /**
   * Picks the tiles for the camera, places the labels and moves them for this frame. Returns true while another
   * frame is needed (fading, tiles loading, a placement or terrain reads waiting).
   *
   * @hot
   */
  update(frame: SymbolFrame): boolean {
    this.requestFrame = frame.requestFrame
    const summary = this.host.summary

    if (this.disposed || summary === null) return false

    const plane = this.host.screenClipPlane ?? UNCLIPPED_PLANE

    setScreenClipMask(this.material, plane)
    this.effects.setScreenClip(plane)
    const view = frame.view
    const cameraMoved = this.trackCamera(frame)

    this.viewportPixels.value.set(frame.widthPixels, frame.heightPixels)
    this.luminance.value = view.flatMapLuminance
    this.host.glyphAtlas.upload()
    this.host.imageAtlas.upload()
    // The morph moves the ground on the GPU between two projections: labels wait for it to settle.
    const morphing = view.transitioning || (view.morph > 0 && view.morph < 1)

    // Entering or leaving the morph: hide the labels at once, or place them again at once.
    if (morphing !== this.wasMorphing) {
      this.placementDue = true
      this.lastPlacementMilliseconds = -Infinity
    }

    this.choosePyramid(frame, summary, morphing)
    const tilesChanged = this.tilesChanged

    this.tilesChanged = false
    this.chooseDrawnTiles()
    // A tile that arrives asks for its own frame.
    if (this.isIdle(frame, cameraMoved, tilesChanged, morphing)) return false

    this.wasMorphing = morphing
    // The once-a-second pass with the camera still: terrain that loaded finer may hide or show labels now.
    const periodic = frame.timeMilliseconds - this.lastPassMilliseconds >= IDLE_PASS_INTERVAL_MILLISECONDS

    if (periodic && !cameraMoved && frame.sampleTerrainElevation !== null && frame.view.morph === 0) this.placementDue = true

    this.lastPassMilliseconds = frame.timeMilliseconds

    return this.runPass(frame, morphing)
  }

  /**
   * Whether the camera or the viewport changed since the last frame; then placement and tiles are due.
   *
   * @hot
   */
  protected trackCamera(frame: SymbolFrame): boolean {
    const camera = frame.camera

    camera.updateMatrixWorld()
    const cameraMoved =
      !this.lastCameraMatrix.equals(camera.matrixWorld) ||
      !this.lastProjectionMatrix.equals(camera.projectionMatrix) ||
      this.viewportPixels.value.x !== frame.widthPixels ||
      this.viewportPixels.value.y !== frame.heightPixels

    if (cameraMoved) {
      this.lastCameraMatrix.copy(camera.matrixWorld)
      this.lastProjectionMatrix.copy(camera.projectionMatrix)
      this.placementDue = true
      this.pyramidDue = true
    }

    return cameraMoved
  }

  /**
   * Chooses the tiles again while the camera moves, as often as labels are placed, and now and then when it is still.
   *
   * @hot
   */
  protected choosePyramid(frame: SymbolFrame, summary: MapStyleSummary, morphing: boolean): void {
    const sincePyramid = frame.timeMilliseconds - this.lastPyramidMilliseconds

    if (morphing) return

    if ((this.pyramidDue && sincePyramid >= PLACEMENT_INTERVAL_MILLISECONDS) || this.tilesChanged || sincePyramid > PYRAMID_REFRESH_MILLISECONDS) {
      this.requestTiles(frame, summary)
      this.lastPyramidMilliseconds = frame.timeMilliseconds
      this.pyramidDue = false
    }
  }

  /**
   * Nothing moved, nothing fades, nothing waits: the state texture already holds this frame. A pass still runs now
   * and then to pick up terrain heights refined since.
   *
   * @hot
   */
  protected isIdle(frame: SymbolFrame, cameraMoved: boolean, tilesChanged: boolean, morphing: boolean): boolean {
    return (
      !cameraMoved &&
      !tilesChanged &&
      !this.placementDue &&
      !this.pyramidDue &&
      !this.fading &&
      this.statistics.elevationsPending === 0 &&
      morphing === this.wasMorphing &&
      frame.timeMilliseconds - this.lastPassMilliseconds < IDLE_PASS_INTERVAL_MILLISECONDS
    )
  }

  /**
   * Projects the labels, places them when a placement is due, fades and writes the state. True while another frame
   * is needed.
   *
   * @hot
   */
  protected runPass(frame: SymbolFrame, morphing: boolean): boolean {
    let needsFrame = false
    const candidates = this.frameCandidates

    candidates.length = 0
    if (!morphing) needsFrame = this.projectLabels(frame, candidates) || needsFrame

    const placementWaits = this.placementDue && frame.timeMilliseconds - this.lastPlacementMilliseconds < PLACEMENT_INTERVAL_MILLISECONDS

    if (this.placementDue && !placementWaits) this.placeLabels(frame, candidates, morphing)

    this.fading = this.placement.fade(frame.deltaSeconds)
    needsFrame = this.fading || needsFrame
    this.writeState(morphing)
    candidates.length = 0

    return needsFrame || this.pyramidDue || this.placementDue || this.loading
  }

  /**
   * Hides labels behind terrain, collides the candidates and gives each label its fade state.
   *
   * @hot
   */
  protected placeLabels(frame: SymbolFrame, candidates: LabelCandidate[], morphing: boolean): void {
    const start = performance.now()

    if (!morphing) this.occludeByTerrain(frame, candidates)

    this.placement.place(morphing ? NO_CANDIDATES : candidates, frame.widthPixels, frame.heightPixels)
    // Labels left out of this placement (culled, waiting for their height) have no fade state until the next.
    for (const tile of this.tiles.values()) tile.fades.fill(null)

    let collided = 0

    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index]!

      candidate.tile.fades[candidate.index] = candidate.fade
      if (candidate.fade !== null && !candidate.placed && !candidate.hidden) collided++
    }

    this.statistics.placementMilliseconds = performance.now() - start
    this.statistics.labelsCollided = collided
    this.lastPlacementMilliseconds = frame.timeMilliseconds
    this.placementDue = false
  }

  /** The style loaded or its sources changed: asks for a frame, which picks tiles again. */
  summaryChanged(): void {
    this.tilesChanged = true
    this.requestFrame?.()
  }

  /**
   * Processes again the held tiles `matches` selects (their style, data or feature-state changed). Each keeps showing
   * its labels until the new ones arrive.
   */
  refresh(matches: (request: TileRequest) => boolean): void {
    for (const tile of this.tiles.values()) {
      if (!matches(tile.request)) continue

      tile.refresh?.release()
      const refresh = this.host.acquireSymbolTile(tile.request)

      tile.refresh = refresh
      refresh.promise.then(
        ({ bucket }) => {
          if (tile.refresh !== refresh || this.tiles.get(tile.key) !== tile) return

          tile.lease.release()
          tile.lease = refresh
          tile.refresh = null
          this.setTileSymbols(tile, bucket.symbols ?? null)
        },
        () => {
          if (tile.refresh === refresh) tile.refresh = null

          refresh.release()
        },
      )
    }
  }

  /**
   * The symbol effects (plugins) to draw with, or null for none. `MapStyleOverlay` calls it with
   * `earth.symbolEffects`. Changes apply to the tiles already drawn, without processing them again.
   */
  setSymbolEffects(registry: SymbolEffectRegistry | null): void {
    const effects = this.effects

    if (registry === effects.registry) return

    effects.unsubscribe?.()
    effects.unsubscribe = registry === null ? null : registry.subscribe(() => this.symbolEffectsChanged())
    effects.registry = registry
    this.symbolEffectsChanged()
  }

  /** The style changed: a layer's metadata may name another effect. Free without effects installed. */
  styleChanged(): void {
    if (!this.effects.active) return

    this.regroupTiles()
  }

  protected symbolEffectsChanged(): void {
    if (this.disposed) return

    this.effects.prune()
    this.regroupTiles()
  }

  protected regroupTiles(): void {
    for (const tile of this.tiles.values()) {
      if (tile.mesh !== null && tile.symbols !== null) this.applySymbolEffects(tile.mesh, tile.symbols)
    }

    this.requestFrame?.()
  }

  /** Gives each label the material of its layer's effect (`SymbolEffectMaterials.apply`). */
  protected applySymbolEffects(mesh: Mesh, symbols: SymbolMesh): void {
    this.effects.apply(mesh, symbols)
  }

  dispose(): void {
    this.disposed = true
    for (const tile of this.tiles.values()) this.releaseTile(tile)

    this.tiles.clear()
    this.material.dispose()
    this.effects.dispose()
    this.state.dispose()
    this.glyphState.dispose()
    this.object.removeFromParent()
  }

  /** Asks for the pyramid's tiles of every source, keeping tiles already held. */
  protected requestTiles(frame: SymbolFrame, summary: MapStyleSummary): void {
    const pyramid = computeViewTilePyramid({
      camera: frame.camera,
      widthPixels: frame.widthPixels,
      heightPixels: frame.heightPixels,
      view: frame.view,
      maximumZoom: this.host.maximumZoom,
      groundHeightMeters: frame.centerHeightMeters,
    })
    const requests = symbolTileRequests(pyramid, summary)

    for (const [key, request] of requests) if (!this.tiles.has(key)) this.addTile(key, request)

    const requested = new Set(requests.keys())

    this.requestedKeys = requested
    this.statistics.tilesRequested = requested.size
  }

  protected addTile(key: string, request: TileRequest): void {
    const lease = this.host.acquireSymbolTile(request)
    const tile = createSymbolTile(key, request, lease)

    this.tiles.set(key, tile)
    lease.promise.then(
      ({ bucket }) => {
        // Replaced meanwhile: by another tile, or by a refresh that finished first.
        if (this.tiles.get(key) !== tile || tile.lease !== lease) return

        this.setTileSymbols(tile, bucket.symbols ?? null)
      },
      error => {
        if (this.tiles.get(key) !== tile || tile.lease !== lease || (error as Error | undefined)?.name === 'AbortError') return

        // A failed tile shows nothing; it is asked for again once the camera leaves and comes back.
        console.warn(
          `MapStyleSource: labels of tile ${request.z}/${request.x}/${request.y} could not be processed (${(error as Error).message}). Check that the tile decodes and the style's glyphs URL answers; the tile is retried when it comes back into view.`,
        )
        this.setTileSymbols(tile, null)
      },
    )
  }

  /** Puts a tile's (new) labels in place: geographic anchors, GPU mesh, state slots. */
  protected setTileSymbols(tile: SymbolTile, symbols: SymbolMesh | null): void {
    this.releaseTileDrawing(tile)
    const drawable = fillTileSymbols(tile, symbols)

    this.tilesChanged = true
    this.placementDue = true
    this.requestFrame?.()
    if (drawable && symbols !== null) this.createTileMesh(tile, symbols)
  }

  /** The tile's mesh and its state slots: two state texels a label (its anchor, and its text's shift), one a glyph. */
  protected createTileMesh(tile: SymbolTile, symbols: SymbolMesh): void {
    tile.slotBase = this.state.allocate(symbols.keys.length * 2)
    if (symbols.glyphOffsets.length > 0) tile.glyphSlotBase = this.glyphState.allocate(symbols.glyphOffsets.length)

    const mesh = createSymbolTileMesh(symbols, this.material)

    this.applySymbolEffects(mesh, symbols)
    ;(mesh.userData as SymbolMeshUserData).symbolSlotBase = tile.slotBase
    ;(mesh.userData as SymbolMeshUserData).symbolGlyphSlotBase = Math.max(0, tile.glyphSlotBase)
    mesh.visible = tile.drawn
    tile.mesh = mesh
    this.object.add(mesh)
  }

  /**
   * Draws the requested tiles that loaded, and keeps drawing older tiles that overlap a requested tile still
   * loading (its parent or children), so labels do not blink while zooming. Releases the rest.
   *
   * @hot
   */
  protected chooseDrawnTiles(): void {
    const waiting = this.collectWaitingTiles()
    let drawnCount = 0

    // Deleting the current entry while iterating a Map is safe.
    for (const tile of this.tiles.values()) {
      const requested = this.requestedKeys.has(tile.key)
      const drawn = requested ? tile.loaded : tile.loaded && tile.drawn && standsIn(tile, waiting)

      if (!drawn && !requested) {
        this.releaseTile(tile)
        this.tiles.delete(tile.key)
        this.tilesChanged = true
        continue
      }

      if (drawn !== tile.drawn) this.placementDue = true

      tile.drawn = drawn
      if (tile.mesh !== null) tile.mesh.visible = drawn

      if (drawn) drawnCount++
    }

    waiting.length = 0
    this.statistics.tilesDrawn = drawnCount
  }

  /**
   * The requested tiles still loading, in `waitingTiles`.
   *
   * @hot
   */
  protected collectWaitingTiles(): SymbolTile[] {
    const waiting = this.waitingTiles
    let waitingCount = 0

    for (const key of this.requestedKeys) {
      const tile = this.tiles.get(key)

      if (tile !== undefined && !tile.loaded) waiting[waitingCount++] = tile
    }

    waiting.length = waitingCount

    return waiting
  }

  protected releaseTile(tile: SymbolTile): void {
    tile.lease.release()
    tile.refresh?.release()
    tile.refresh = null
    this.releaseTileDrawing(tile)
  }

  /** Removes the tile's mesh and frees its state slots. */
  protected releaseTileDrawing(tile: SymbolTile): void {
    if (tile.mesh !== null) {
      this.object.remove(tile.mesh)
      tile.mesh.geometry.dispose()
      tile.mesh = null
    }

    if (tile.slotBase !== -1) this.state.release(tile.slotBase, (tile.symbols?.keys.length ?? 0) * 2)

    tile.slotBase = -1
    if (tile.glyphSlotBase !== -1) this.glyphState.release(tile.glyphSlotBase, tile.symbols?.glyphOffsets.length ?? 0)

    tile.glyphSlotBase = -1
  }

  /**
   * Lifts each label of the drawn tiles onto the terrain, projects it, and fills `candidates` with those in front of
   * the camera, above the horizon and near the screen (`LabelProjector`). Returns true when terrain reads had to wait.
   *
   * @hot
   */
  protected projectLabels(frame: SymbolFrame, candidates: LabelCandidate[]): boolean {
    const projector = this.projector
    const waiting = projector.project(frame, this.tiles.values(), candidates)

    if (projector.placementDue) this.placementDue = true

    this.statistics.labels = projector.labels
    this.statistics.elevationsPending = projector.elevationsPending

    return waiting
  }

  /**
   * Hides labels behind terrain (`TerrainOcclusion`); placement then fades them out like a collision. Globe only.
   *
   * @hot
   */
  protected occludeByTerrain(frame: SymbolFrame, candidates: LabelCandidate[]): void {
    this.statistics.labelsOccluded = this.occlusion.occlude(frame, candidates)
  }

  /**
   * Writes every slot's screen position, scale and opacity, and uploads the state.
   *
   * @hot
   */
  protected writeState(morphing: boolean): void {
    this.statistics.labelsShown = writeSymbolState(this.tiles.values(), this.state, this.glyphState, morphing)
    this.state.upload()
    this.glyphState.upload()
  }
}

/**
 * Whether an older tile stands in for a requested one still loading: the same source, overlapping.
 *
 * @hot
 */
const standsIn = (tile: SymbolTile, waiting: SymbolTile[]): boolean => {
  for (let index = 0; index < waiting.length; index++) {
    const other = waiting[index]!

    if (other.request.sourceId === tile.request.sourceId && overlaps(tile, other)) return true
  }

  return false
}
