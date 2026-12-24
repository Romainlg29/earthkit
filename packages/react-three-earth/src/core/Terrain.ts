import type { Scene } from 'three'
import { Color, Group, type Camera, type Object3D, type Raycaster, type RenderTarget, type Vector3 } from 'three'
import type { NodeMaterial, WebGPURenderer } from 'three/webgpu'

import type { DrapedLayerRegistry } from '../plugins/drapedLayers.js'
import type { StyleLayerTypeRegistry } from '../plugins/styleLayerTypes.js'
import type { SymbolEffectRegistry } from '../plugins/symbolEffects.js'
import type { TerrainShadingRegistry } from '../plugins/terrainShadings.js'
import { EarthTilesRenderer } from '../tiles/EarthTilesRenderer.js'
import { FlatMapPlugin } from '../tiles/FlatMapPlugin.js'
import { ImageOverlayPlugin } from '../tiles/ImageOverlayPlugin.js'
import { MAXIMUM_TERRAIN_LAYERS } from '../tiles/wrapOverlaysNodeMaterial.js'
import { TileMaterialReplacementPlugin, type MaterialFactory } from '../tiles/TileMaterialReplacementPlugin.js'
import type { BackgroundCompilationGroup } from './backgroundCompilation.js'
import { SettledSelectionPlugin } from '../tiles/SettledSelectionPlugin.js'
import { WaterInView } from '../tiles/WaterInView.js'
import { budgetTiles, createTilesScene, extrusionsOf, prepareLoadedModels, recomposeScene, screenSymbolsOf, TERRAIN_LAYER } from './terrainSupport.js'
import type { FrameRequestDispatcher } from './terrainSupport.js'
import { TilesFadePlugin } from '../tiles/TilesFadePlugin.js'
import { raycastTerrainTiles } from '../tiles/raycastTerrainTiles.js'
import { TerrainShadingSet } from '../tiles/terrainMaterialSlots.js'
import { nextTerrainVersion, TerrainHeights } from '../tiles/terrainHeights.js'
import type { TerrainEditSet } from './terrainEdits.js'
import type { ImageryFrameStatistics } from '../tiles/imagery/ImageryStatistics.js'
import type { ViewMorph } from '../view/ViewMorph.js'
import type { ExtrusionFrame, Extrusions, ExtrusionsInspection } from '../vector/extrusions/Extrusions.js'
import type { ScreenLabelInspection, ScreenSymbols, ScreenSymbolsInspection, SymbolFrame } from '../vector/symbols/ScreenSymbols.js'
import type { AttributionProvider } from './attribution.js'
import type { Imagery } from './Imagery.js'
import type { TerrainSource } from './sources.js'
import { TerrainShadingWarmUps } from './terrain/TerrainShadingWarmUps.js'

/**
 * What a `Terrain` is built from: its source, quality settings and memory budget.
 */
export interface TerrainOptions {
  /** The terrain source. Only the first one is used for now. */
  sources: TerrainSource[]
  /** Screen-space error target in pixels: lower is sharper and loads more. Default: 2 (QuantizedMeshPlugin's recommended setting). */
  errorTargetPixels?: number
  /** GPU memory budget for terrain geometry and imagery, in bytes. Default: 300 MB, sized for phones. */
  memoryBudgetBytes?: number
  /** Cross-fade tiles as they swap level of detail. Default: true. */
  fade?: boolean
  /** Builds each tile's material. Default: an untextured `MeshStandardNodeMaterial`. */
  material?: MaterialFactory
  /**
   * Main-thread time per frame for composing imagery onto terrain tiles on the GPU, in milliseconds. At
   * least one terrain tile is composed per frame regardless. Default: 2.
   */
  imageryCompositionBudgetMilliseconds?: number
  /**
   * Scales the terrain's heights, as MapLibre's terrain `exaggeration`: 1.5 draws mountains half again as high. Applied
   * in the vertex shader, so changing it costs no reload. Controls, `queryTerrainElevation`, `unproject`, labels and
   * anchored elements read the heights as drawn. Default: 1.
   */
  exaggeration?: number
}

const MEGABYTE_BYTES = 2 ** 20
/** 3DTilesRenderer's `rootLoadingState` values (its `UNLOADED` and `LOADING` constants). */
const ROOT_UNLOADED = 0
const ROOT_LOADING = 2

/** 3DTilesRenderer events asking for another `update` or render. */
const FRAME_REQUEST_EVENTS = ['needs-update', 'needs-render', 'load-error'] as const

/**
 * How `Terrain.renderTiles` draws the tiles: the node material every tile is drawn with, and the colour and alpha
 * (default 1) the target is cleared to first.
 *
 * @example
 * ```ts
 * import type { TerrainTilesDrawing } from '@earthkit/globe'
 * import { Color } from 'three'
 * import { MeshBasicNodeMaterial } from 'three/webgpu'
 *
 * const drawing: TerrainTilesDrawing = { material: new MeshBasicNodeMaterial(), clearColor: new Color(0, 0, 0), clearAlpha: 0 }
 * console.log(drawing.clearAlpha)
 * ```
 */
export interface TerrainTilesDrawing {
  material: NodeMaterial
  clearColor: Color
  clearAlpha?: number
}

/**
 * The ground: a terrain tile pyramid with imagery layers draped on it.
 *
 * @example
 * ```ts
 * import { QuantizedMeshSource, Terrain, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * earth.setTerrain(
 *   new Terrain({
 *     sources: [new QuantizedMeshSource({ url: 'https://example.com/terrain/' })],
 *     exaggeration: 1.5,
 *   }),
 * )
 * ```
 */
export class Terrain implements AttributionProvider {
  readonly tiles: EarthTilesRenderer
  readonly overlays: ImageOverlayPlugin
  /** Lays the tiles on the flat map and morphs them (see `setView`). */
  readonly flatMap: FlatMapPlugin
  /** Labels of its map style sources that face the viewer, drawn over the tiles. `Earth.setTerrain` adds it to the earth. */
  readonly symbols = new Group()
  /** Buildings (`fill-extrusion` layers) of its map style sources standing in 3D. `Earth.setTerrain` adds it to the earth. */
  readonly extrusions = new Group()
  protected readonly imagery = new Set<Imagery>()
  /** `renderTiles`' scene: empty but while it draws. The tiles' world matrices are brought up to date before, not by it. */
  protected readonly tilesScene = createTilesScene()
  protected readonly source: TerrainSource
  /** Set when the tiles ask for another `update` (a tile finished loading), cleared by `update`. */
  protected updateRequested = false
  protected visibleTilesVersionValue = nextTerrainVersion()
  protected readonly waterReader = new WaterInView()
  protected readonly heights = new TerrainHeights()
  /** The tiles' materials, which compile in the background until the first tile is drawn. */
  protected readonly compilationGroup: BackgroundCompilationGroup
  /** The plugins' terrain shadings its tile materials run, from the earth's registry (`setTerrainShadings`). */
  protected readonly shadings = new TerrainShadingSet()
  protected unsubscribeShadings: (() => void) | null = null
  /** Changes of shadings once tiles are on screen, compiling in the background before the tiles take them. */
  protected readonly warmUps: TerrainShadingWarmUps
  /** Set by `dispose`: a second call (the earth's, then the app's own) does nothing. */
  protected disposed = false

  constructor({
    sources,
    errorTargetPixels,
    memoryBudgetBytes = 300 * MEGABYTE_BYTES,
    fade = true,
    material,
    imageryCompositionBudgetMilliseconds,
    exaggeration = 1,
  }: TerrainOptions) {
    const [source, ...ignored] = sources

    if (source === undefined) throw new Error('Terrain: needs one source, for example new QuantizedMeshSource({ url }).')

    if (ignored.length > 0) console.warn('Terrain: only the first source is used for now; stacking terrain sources is planned.')

    this.source = source
    this.tiles = new EarthTilesRenderer(source.url)
    for (const plugin of source.createPlugins()) this.tiles.registerPlugin(plugin)

    const materials = new TileMaterialReplacementPlugin(material, this.shadings)

    this.compilationGroup = materials.compilationGroup
    this.tiles.registerPlugin(materials)
    this.overlays = new ImageOverlayPlugin({ compositionBudgetMilliseconds: imageryCompositionBudgetMilliseconds, shadings: this.shadings })
    this.tiles.registerPlugin(this.overlays)
    this.warmUps = new TerrainShadingWarmUps({
      tiles: this.tiles,
      overlays: this.overlays,
      recomposeTiles: () => this.recomposeTiles(),
      requestRender: () => this.requestRender(),
    })
    // An imagery layer added once tiles are on screen needs one more layer slot in the tiles' shader: the tiles keep the
    // shader they have, the new layer waiting, until the new one has compiled behind them.
    this.overlays.onShaderLayersWanted = layerCount => {
      if (!this.compilationGroup.drawn) return true

      if (this.warmUps.current?.shaderLayers !== layerCount) this.warmUps.start()

      return false
    }
    if (fade) this.tiles.registerPlugin(new TilesFadePlugin())

    this.flatMap = new FlatMapPlugin()
    this.tiles.registerPlugin(this.flatMap)
    this.tiles.registerPlugin(new SettledSelectionPlugin())

    prepareLoadedModels(this.tiles, { terrainEdits: this.flatMap.terrainEdits, requestRender: () => this.requestRender() })
    ;(this.tiles as unknown as FrameRequestDispatcher).addEventListener('tile-visibility-change', () => {
      this.visibleTilesVersionValue = nextTerrainVersion()
    })
    // A failed load needs an update too, to see that nothing is loading any more.
    for (const type of ['needs-update', 'load-error']) {
      ;(this.tiles as unknown as FrameRequestDispatcher).addEventListener(type, () => {
        this.updateRequested = true
      })
    }

    if (errorTargetPixels !== undefined) this.tiles.errorTarget = errorTargetPixels

    budgetTiles(this.tiles, this.overlays, memoryBudgetBytes)
    this.exaggeration = exaggeration
  }

  /** How much heights are scaled when drawn (see `TerrainOptions.exaggeration`). */
  get exaggeration(): number {
    return this.flatMap.exaggeration
  }

  set exaggeration(value: number) {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`Terrain: exaggeration must be a finite number of 0 or more (1 draws heights as they are), got ${value}.`)
    }

    if (value === this.flatMap.exaggeration) return

    this.flatMap.exaggeration = value
    this.tiles.exaggeration = value
    this.handleGroundMoved()
  }

  /** The ground moved: what reads it reads it again, and the tiles are selected again even under a still camera. */
  protected handleGroundMoved(): void {
    this.visibleTilesVersionValue = nextTerrainVersion()
    this.updateRequested = true
    ;(this.tiles as unknown as FrameRequestDispatcher).dispatchEvent({ type: 'needs-update' })
  }

  /**
   * Ground flattened, raised or lowered, from `TerrainEditSet`s applied in order; `[]` puts the source back. The tiles
   * move their vertices, so drawing, raycasts, `sampleElevation`, anchors on the ground and the flat map all follow.
   * Only the loaded tiles the edits touch, or touched, are updated.
   */
  setTerrainEdits(editSets: readonly TerrainEditSet[]): void {
    if (this.flatMap.terrainEdits.show(editSets) > 0) this.handleGroundMoved()
  }

  /** The terrain edits the ground shows, oldest first (see `setTerrainEdits`). */
  get terrainEdits(): readonly TerrainEditSet[] {
    return this.flatMap.terrainEdits.editSets
  }

  /** The credits of the terrain source. */
  getAttributions(): readonly string[] {
    return this.source.getAttributions?.() ?? []
  }

  /** Calls `listener` when `getAttributions()` changes. Returns a function that removes it. */
  addAttributionListener(listener: () => void): () => void {
    return this.source.addAttributionListener?.(listener) ?? (() => {})
  }

  /** The object to add to the scene. */
  get object(): Object3D {
    return this.tiles.group
  }

  /** Follows a globe-to-map morph: tiles are selected and drawn for it. `Earth.setTerrain` calls it. */
  setView(view: ViewMorph | null): void {
    this.tiles.view = view
    this.flatMap.view = view
  }

  /** The custom style layer types (plugins) its map style sources draw. `Earth.setTerrain` calls it. */
  setStyleLayerTypes(registry: StyleLayerTypeRegistry | null): void {
    this.overlays.setStyleLayerTypes(registry)
  }

  /** The symbol effects (plugins) its map style sources draw labels with. `Earth.setTerrain` calls it. */
  setSymbolEffects(registry: SymbolEffectRegistry | null): void {
    this.overlays.setSymbolEffects(registry)
  }

  /**
   * The terrain shadings (plugins) its tile materials run over their own nodes and the imagery. `Earth.setTerrain`
   * calls it. A change rebuilds the loaded tiles' shaders, without reloading them.
   */
  setTerrainShadings(registry: TerrainShadingRegistry | null): void {
    this.unsubscribeShadings?.()
    this.unsubscribeShadings = null
    const apply = (): void => {
      this.shadings.setDefinitions(registry?.ordered() ?? [])
      // Before the first tile is drawn, the tiles' own materials compile in the background; after, the tiles keep their
      // shader until the new one has compiled behind them, rather than block a frame while every tile recompiles.
      if (this.compilationGroup.drawn) this.warmUps.start()
      else this.recomposeTiles()
    }

    if (registry !== null) this.unsubscribeShadings = registry.subscribe(apply)

    if (registry !== null || this.shadings.definitions.length > 0) apply()
  }

  /** Rebuilds every loaded tile's materials for the current shadings, and asks for a frame. */
  protected recomposeTiles(): void {
    this.tiles.forEachLoadedModel((scene: Object3D) => recomposeScene(scene))
    this.requestRender()
  }

  protected requestRender(): void {
    ;(this.tiles as unknown as FrameRequestDispatcher).dispatchEvent({ type: 'needs-render' })
  }

  /** The draped layers (plugins) it draws above its imagery. `Earth.setTerrain` calls it. */
  setDrapedLayers(registry: DrapedLayerRegistry | null): void {
    this.overlays.setDrapedLayers(registry)
  }

  /** Throws, stating the fix, when the layer's sources do not fit the terrain's layer slots (shared with draped layers). */
  addImagery(imagery: Imagery): void {
    if (this.imagery.has(imagery)) return

    if (imagery.overlays.length > this.overlays.freeLayerSlots) {
      throw new Error(
        `Terrain: this imagery layer has ${imagery.overlays.length} sources but only ${this.overlays.freeLayerSlots} terrain layer slots are left ` +
          `(imagery sources and draped layers share ${MAXIMUM_TERRAIN_LAYERS}). Remove an imagery layer or a plugin's draped layer first.`,
      )
    }

    this.imagery.add(imagery)
    for (const overlay of imagery.overlays) {
      this.overlays.addOverlay(overlay as never)
      const symbols = screenSymbolsOf(overlay)

      if (symbols !== null) this.symbols.add(symbols.object)

      const extrusions = extrusionsOf(overlay)

      if (extrusions !== null) this.extrusions.add(extrusions.object)
    }
  }

  removeImagery(imagery: Imagery): void {
    if (!this.imagery.delete(imagery)) return

    for (const overlay of imagery.overlays) {
      this.overlays.deleteOverlay(overlay as never)
      const symbols = screenSymbolsOf(overlay)

      if (symbols !== null) this.symbols.remove(symbols.object)

      const extrusions = extrusionsOf(overlay)

      if (extrusions !== null) this.extrusions.remove(extrusions.object)
    }
  }

  /**
   * Draws the terrain's tiles alone, as they stand this frame, from `camera` into `target`, every tile with `material`:
   * a node material reading the terrain's nodes (`terrainElevationMeters`, `terrainWaterMask`, …) in its `outputNode`.
   * The tiles keep their own vertex positions (morph, exaggeration). For a plugin's own view of the ground, as a sea's
   * map of the water and the seafloor around the camera. Returns false, drawing nothing, while the tiles are in no scene.
   * Keep the drawing object across frames: the call allocates nothing of its own.
   */
  renderTiles(
    renderer: WebGPURenderer,
    camera: Camera,
    target: RenderTarget,
    { material, clearColor, clearAlpha = 1 }: Readonly<TerrainTilesDrawing>,
  ): boolean {
    const group = this.tiles.group
    let root: Object3D = group
    // Hidden with an ancestor (a hidden earth), the tiles draw nothing, as in the app's own frame.
    let shown = group.visible

    while (root.parent !== null) {
      root = root.parent
      shown &&= root.visible
    }

    if (!(root as Scene).isScene) return false

    // Drawn through a scene of its own that lends the tiles' group as its only child (its parent stays the app's): three
    // walks only the tiles to build the render list, not every label, building and marker of the app's scene.
    const scene = this.tilesScene

    scene.overrideMaterial = material
    scene.children = shown ? [group] : []
    if (shown) group.updateWorldMatrix(true, true)

    const saved = {
      layers: camera.layers.mask,
      target: renderer.getRenderTarget(),
      mrt: renderer.getMRT(),
      autoClear: renderer.autoClear,
      clearAlpha: renderer.getClearAlpha(),
    }

    renderer.getClearColor(scratchClearColor)
    camera.layers.set(TERRAIN_LAYER)
    try {
      renderer.setMRT(null)
      renderer.setRenderTarget(target)
      renderer.setClearColor(clearColor, clearAlpha)
      renderer.clear()
      renderer.autoClear = false
      renderer.render(scene, camera)
    } finally {
      scene.children = []
      scene.overrideMaterial = null
      camera.layers.mask = saved.layers
      renderer.setRenderTarget(saved.target)
      renderer.setMRT(saved.mrt)
      renderer.autoClear = saved.autoClear
      renderer.setClearColor(scratchClearColor, saved.clearAlpha)
    }

    return true
  }

  /**
   * Goes up whenever a terrain tile is shown or hidden, terrain edits move the ground or the exaggeration changes: heights
   * read before may have changed. No two terrains share a value.
   */
  get visibleTilesVersion(): number {
    return this.visibleTilesVersionValue
  }

  /**
   * Whether a tile on screen may show water (`terrainWaterMask`), so a sea can rest while the view holds none. True until
   * tiles show.
   *
   * @hot
   */
  get waterInView(): boolean {
    return this.waterReader.read(this.tiles.visibleTiles as Set<object>, this.visibleTilesVersionValue)
  }

  /** Goes up whenever a terrain tile turns active or inactive (off screen too): what a raycast tests may have changed. */
  get activeTilesVersion(): number {
    return this.tiles.activeTilesVersion
  }

  /**
   * Height of the terrain as drawn (exaggerated) at a position (radians), in metres above the ellipsoid, from the deepest visible
   * tile there; null where no visible tile covers it. Cheaper than a raycast: for many reads per frame (labels).
   */
  sampleElevation(longitudeRadians: number, latitudeRadians: number): number | null {
    return this.heights.follow(this.tiles.visibleTiles, this.visibleTilesVersionValue).height(longitudeRadians, latitudeRadians, this.flatMap.exaggeration)
  }

  /**
   * How far along a raycaster's ray it first meets the loaded terrain, as drawn on the globe (tiles off screen count), in
   * scene units; the point is written to `target`. Infinity where it meets none. For rays cast every frame:
   * three's `raycaster.intersectObject(terrain.object)` allocates objects for every tile.
   */
  raycast(raycaster: Raycaster, target: Vector3): number {
    return raycastTerrainTiles(this.tiles, this.flatMap, raycaster, target)
  }

  /**
   * How much the ground at a position (radians) may still move as finer tiles load, in metres: the geometric error of the
   * tile `sampleElevation` reads, kilometres for the coarse tiles that load first. It says nothing of the source's own
   * accuracy. Null where no visible tile covers it.
   */
  sampleElevationErrorMeters(longitudeRadians: number, latitudeRadians: number): number | null {
    return this.heights.follow(this.tiles.visibleTiles, this.visibleTilesVersionValue).error(longitudeRadians, latitudeRadians, this.flatMap.exaggeration)
  }

  /** True when a map style source draws labels that face the viewer. */
  get hasScreenSymbols(): boolean {
    return this.symbols.children.length > 0
  }

  /**
   * Places the labels that face the viewer for this frame (after `update`, so terrain heights are current). Returns
   * true while they need another frame. `Earth.update` calls it.
   */
  updateSymbols(frame: SymbolFrame): boolean {
    let needsFrame = false

    for (const imagery of this.imagery) {
      for (const overlay of imagery.overlays) {
        const symbols = screenSymbolsOf(overlay)

        if (symbols !== null) needsFrame = symbols.update(frame) || needsFrame
      }
    }

    return needsFrame
  }

  /** True when a map style source draws `fill-extrusion` layers in 3D. */
  get hasExtrusions(): boolean {
    return this.extrusions.children.length > 0
  }

  /** Sets the buildings standing in 3D for this frame (after `update`, so terrain heights are current). Returns true while they need another frame. */
  updateExtrusions(frame: ExtrusionFrame): boolean {
    let needsFrame = false

    for (const imagery of this.imagery) {
      for (const overlay of imagery.overlays) {
        const extrusions = extrusionsOf(overlay)

        if (extrusions !== null) needsFrame = extrusions.update(frame) || needsFrame
      }
    }

    return needsFrame
  }

  /** Buildings standing in 3D, summed over the map style sources. Null when none draws them. */
  inspectExtrusions(): ExtrusionsInspection | null {
    let total: ExtrusionsInspection | null = null

    for (const extrusions of this.allExtrusions()) {
      const inspection = extrusions.inspect()

      if (total === null) total = inspection
      else for (const key of Object.keys(total) as Array<keyof ExtrusionsInspection>) total[key] += inspection[key]
    }

    return total
  }

  protected *allExtrusions(): Iterable<Extrusions> {
    for (const imagery of this.imagery) {
      for (const overlay of imagery.overlays) {
        const extrusions = extrusionsOf(overlay)

        if (extrusions !== null) yield extrusions
      }
    }
  }

  /** Labels facing the viewer, summed over the map style sources. Null when none draws them. */
  inspectSymbols(): ScreenSymbolsInspection | null {
    let total: ScreenSymbolsInspection | null = null

    for (const symbols of this.screenSymbols()) {
      const inspection = symbols.inspect()

      if (total === null) total = inspection
      else for (const key of Object.keys(total) as Array<keyof ScreenSymbolsInspection>) total[key] += inspection[key]
    }

    return total
  }

  /** The labels facing the viewer on the screen as of the last frame, over every map style source. For tests and devtools. */
  getScreenLabels(): ScreenLabelInspection[] {
    return [...this.screenSymbols()].flatMap(symbols => symbols.getScreenLabels())
  }

  protected *screenSymbols(): Iterable<ScreenSymbols> {
    for (const imagery of this.imagery) {
      for (const overlay of imagery.overlays) {
        const symbols = screenSymbolsOf(overlay)

        if (symbols !== null) yield symbols
      }
    }
  }

  /**
   * Main-thread imagery work over the last frame: terrain tiles composed and milliseconds spent, with a
   * breakdown. For on-device profiling; `Earth.inspect()` reports the main figures. The object is reused
   * every frame: copy it to keep it.
   */
  get imageryStatistics(): ImageryFrameStatistics {
    return this.overlays.statistics.lastFrame
  }

  /** Imagery compositions waiting for a later frame's budget. */
  get imageryCompositionsPending(): number {
    return this.overlays.compositor.pendingCount
  }

  /** Imagery textures waiting to be redrawn after an `invalidate` (vector map styles, draped layers), or being redrawn. */
  get imageryRecompositionsPending(): number {
    let count = this.overlays.drapedRecompositionsPending

    for (const imagery of this.imagery) {
      for (const overlay of imagery.overlays) {
        const pending = (overlay as { recompositionsPending?: unknown }).recompositionsPending

        if (typeof pending === 'number') count += pending
      }
    }

    return count
  }

  /**
   * True while tiles are shown but none has been drawn yet, or a map style's labels or buildings likewise: their first
   * shader compiles in the background (when the renderer is the earth's). `Earth` reads it with `loading`, since the frame a tile is shown, its compile has not started.
   */
  get waitingForFirstCompile(): boolean {
    if (!this.compilationGroup.drawn && this.tiles.visibleTiles.size > 0 && this.tiles.group.visible) return true

    // A map style's labels and buildings shown for the first time.
    for (const imagery of this.imagery) {
      for (const overlay of imagery.overlays) {
        if (screenSymbolsOf(overlay)?.waitingForFirstCompile === true || extrusionsOf(overlay)?.waitingForFirstCompile === true) return true
      }
    }

    return false
  }

  /**
   * True while the tileset's root or terrain tiles are queued, downloading or parsing, a loaded tile still waits for the next
   * `update` to be shown, or imagery waits to be composed or redrawn after `invalidate`. `Earth` reads it for the `idle` event.
   */
  get loading(): boolean {
    const { stats, rootLoadingState, isLoading } = this.tiles as unknown as {
      stats: { queued: number; downloading: number; parsing: number }
      rootLoadingState: number
      /** Download, parse or child-preparation tasks still running (3DTilesRenderer's own `tiles-load-end` test). */
      isLoading: boolean
    }

    if (rootLoadingState === ROOT_UNLOADED || rootLoadingState === ROOT_LOADING || isLoading) return true

    for (const imagery of this.imagery) {
      for (const overlay of imagery.overlays) {
        if (screenSymbolsOf(overlay)?.loading === true || extrusionsOf(overlay)?.loading === true) return true
      }
    }

    // A change of shadings compiling before its swap (`warmUps.start`): the frame that shows it is still to come.
    if (this.warmUps.current !== null) return true

    return (
      this.updateRequested ||
      stats.queued + stats.downloading + stats.parsing > 0 ||
      this.imageryCompositionsPending > 0 ||
      this.imageryRecompositionsPending > 0
    )
  }

  /**
   * Calls `listener` whenever the terrain needs another frame: tiles finished loading, or imagery is still
   * waiting to be composed. Hosts that render on demand (R3F `frameloop="demand"`) forward it to their
   * invalidate. Returns a function that removes the listener.
   */
  addFrameRequestListener(listener: () => void): () => void {
    const tiles = this.tiles as unknown as FrameRequestDispatcher

    for (const type of FRAME_REQUEST_EVENTS) tiles.addEventListener(type, listener)

    return () => {
      for (const type of FRAME_REQUEST_EVENTS) tiles.removeEventListener(type, listener)
    }
  }

  /**
   * Selects and loads tiles for this camera, and composes imagery that finished loading. Call once per
   * frame before rendering.
   */
  update(camera: Camera, renderer: WebGPURenderer): void {
    this.updateRequested = false
    if (this.warmUps.pending) this.warmUps.update()

    this.tiles.setCamera(camera)
    this.tiles.setResolutionFromRenderer(camera, renderer as never)
    this.tiles.update()
    this.overlays.composeImagery(renderer)
  }

  /**
   * Frees the tiles and their plugins for good. Safe to call again: `Earth.dispose` disposes its terrain, and
   * `<Terrain>` (or the app) its own after.
   */
  dispose(): void {
    if (this.disposed) return

    this.disposed = true
    this.unsubscribeShadings?.()
    this.unsubscribeShadings = null
    this.warmUps.disposeAll()
    this.tiles.dispose()
  }
}

const scratchClearColor = new Color()
