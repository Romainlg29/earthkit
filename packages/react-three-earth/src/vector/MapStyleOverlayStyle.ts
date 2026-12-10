import { Mesh } from 'three'
import type { MeshBasicNodeMaterial } from 'three/webgpu'

import type { StyleLayerTypeDefinition, StyleLayerTypeRegistry } from '../plugins/styleLayerTypes.js'
import type { SymbolEffectRegistry } from '../plugins/symbolEffects.js'
import { createCompositeMaterial, createCustomLayerMaterial } from './customLayerMaterials.js'
import { HEATMAP_LAYER_TYPE } from './heatmap/heatmapLayerType.js'
import type { SequencedStyleChange } from './MapStyle.js'
import type { MapStyleBackend } from './MapStyleBackend.js'
import { boundsToMercatorRectangles, tileOverlapsWithMargin, type MercatorRectangle } from './worker/rectangles.js'
import {
  TILE_SIZE_PIXELS,
  type FeatureState,
  type MapStyleSourceSummary,
  type MapStyleSummary,
  type StyleCommand,
  type StyleUpdateResult,
  type TileRequest,
} from './worker/types.js'
import { MapStyleOverlayState } from './MapStyleOverlayState.js'
import {
  type RegionTile,
  type CustomLayerType,
  sourcesToRebuild,
  sourcesToRedraw,
  everyRegionChanged,
  parseRegionKey,
  bucketKey,
  parseBucketKey,
} from './mapStyleOverlaySupport.js'

/** Style changes in a `MapStyleOverlay`: custom layer types, commands, feature states, and which tiles and regions they touch. */
export abstract class MapStyleOverlayStyle extends MapStyleOverlayState {
  protected abstract getRegionTiles(range: readonly number[], level: number): RegionTile[]

  /**
   * The custom style layer types (plugins) to draw, or null for none. `ImageOverlayPlugin` calls it with
   * `earth.styleLayerTypes`. Changes reach the worker as they are made: layers of a new type appear, and
   * those of a removed one disappear, without fetching tiles again.
   */
  setStyleLayerTypes(registry: StyleLayerTypeRegistry | null): void {
    if (registry === this.styleLayerTypes) return

    this.unsubscribeLayerTypes?.()
    this.unsubscribeLayerTypes = null
    this.styleLayerTypes = registry
    if (registry !== null) this.unsubscribeLayerTypes = registry.subscribe(() => this.scheduleLayerTypes())

    this.scheduleLayerTypes()
  }

  /**
   * The symbol effects (plugins) labels facing the viewer are drawn with, or null for none. `ImageOverlayPlugin`
   * calls it with `earth.symbolEffects`. Draped labels (`symbols: 'draped'`) keep the standard look.
   */
  setSymbolEffects(registry: SymbolEffectRegistry | null): void {
    this.screenSymbols?.setSymbolEffects(registry)
  }

  /** Sends the layer types once per task: plugins installed together cost one recompile. */
  protected scheduleLayerTypes(): void {
    if (this.layerTypesScheduled) return

    this.layerTypesScheduled = true
    queueMicrotask(() => {
      this.layerTypesScheduled = false
      this.sendLayerTypes()
    })
  }

  /** Sends the current layer types to the backend; before it started, its snapshot carries them. */
  protected sendLayerTypes(): void {
    this.pruneCustomLayerTypes()
    if (this.disposed || this.backend === null || this.snapshotSequence < 0) return

    const layerTypes = this.styleLayerTypes?.describe() ?? []

    this.enqueueStyleWork(
      backend => backend.setLayerTypes(layerTypes),
      result => {
        const drawnBefore = this.summary?.customLayerTypes.join('\u0000')

        this.applyStyleResult(result)
        // Reach and offscreen passes change only with the types the style draws.
        if (result.rebuiltSources.length > 0 || result.summary.customLayerTypes.join('\u0000') !== drawnBefore) this.markRegionsStale(() => true)
      },
    )
  }

  /** Frees the GPU side of types that were removed or registered again. */
  protected pruneCustomLayerTypes(): void {
    for (const [type, entry] of this.customLayerTypes) {
      if (this.layerTypeDefinition(type) === entry.definition && !this.disposed) continue

      entry.material?.dispose()
      ;(entry.composite?.material as MeshBasicNodeMaterial | undefined)?.dispose()
      this.customLayerTypes.delete(type)
    }
  }

  /** A registered layer type's material (and composite), built on first use; null when it cannot draw. */
  protected getCustomLayerType(type: string): CustomLayerType | null {
    const definition = this.layerTypeDefinition(type)

    if (definition === undefined) return null

    let entry = this.customLayerTypes.get(type)

    if (entry?.definition === definition) return entry.material === null ? null : entry

    if (entry !== undefined) {
      entry.material?.dispose()
      ;(entry.composite?.material as MeshBasicNodeMaterial | undefined)?.dispose()
    }

    entry = { definition, material: null, composite: null }
    if (definition === this.heatmap.definition) {
      entry.prepareDraw = (object, layerId, zoom) => this.heatmap.prepareDraw(object, layerId, zoom)
      entry.prepareComposite = (object, layerId, zoom) => this.heatmap.prepareComposite(object, layerId, zoom)
    }

    try {
      entry.material = createCustomLayerMaterial(definition)
      if (definition.offscreen !== undefined) {
        entry.composite = new Mesh(this.background.geometry, createCompositeMaterial(definition, this.layerTexture))
        entry.composite.position.set(0.5, 0.5, 0)
        entry.composite.frustumCulled = false
      }
    } catch (error) {
      entry.material = null
      console.error(`MapStyleSource: layer type "${type}" could not build its material, its layers are skipped. Fix its createMaterial.`, error)
    }

    this.customLayerTypes.set(type, entry)

    return entry.material === null ? null : entry
  }

  /** Warns once per type about style layers whose type no installed plugin provides. */
  protected reportMissingLayerTypes(summary: MapStyleSummary): void {
    const byType = new Map<string, string[]>()

    for (const [layerId, type] of summary.missingLayerTypes) byType.set(type, [...(byType.get(type) ?? []), layerId])

    for (const [type, layerIds] of byType) {
      if (this.warnedLayerTypes.has(type)) continue

      this.warnedLayerTypes.add(type)
      console.warn(
        `MapStyleSource: style layer "${layerIds[0]}"${layerIds.length > 1 ? ` (and ${layerIds.length - 1} more)` : ''} has type "${type}", which no installed plugin provides: install the plugin that registers it.`,
      )
    }
  }

  /** A plugin's layer type, or a built-in one (`heatmap`). */
  protected layerTypeDefinition(type: string): StyleLayerTypeDefinition | undefined {
    return type === HEATMAP_LAYER_TYPE ? this.heatmap.definition : this.styleLayerTypes?.get(type)
  }

  /** The largest reach of the custom layers the style draws at a zoom, in pixels. */
  protected maximumReachPixelsAt(level: number): number {
    this.heatmap.setLayers(this.summary?.heatmapLayers)
    let reach = 0

    for (const type of this.summary?.customLayerTypes ?? []) {
      reach = Math.max(reach, type === HEATMAP_LAYER_TYPE ? this.heatmap.reachPixelsAt(level) : (this.styleLayerTypes?.get(type)?.maximumReachPixels ?? 0))
    }

    return reach
  }

  protected readonly receiveStyleChanges = (changes: SequencedStyleChange[]): void => {
    if (this.disposed || this.backend === null || this.snapshotSequence < 0) return

    const fresh = changes.filter(change => change.sequence > this.snapshotSequence)

    if (fresh.length === 0) return

    if (fresh.some(({ change }) => change.type === 'reload')) {
      this.reloadStyle()

      return
    }

    const commands: StyleCommand[] = []
    const states = new Map<string, FeatureState | null>()

    for (const { change } of fresh) {
      if (change.type === 'command') commands.push(change.command)
      else if (change.type === 'featureState') states.set(change.key, change.state)
    }

    if (commands.length > 0) this.sendStyleCommands(commands)

    if (states.size > 0) this.sendFeatureStates(states)
  }

  /** Runs `apply` with the backend's answer once the answers to earlier changes were applied. */
  protected enqueueStyleWork<Value>(send: (backend: MapStyleBackend) => Promise<Value>, apply: (value: Value) => void): void {
    const backend = this.requireBackend()
    const answer = send(backend)

    answer.catch(() => {}) // a rejection is handled below, in order
    // A backend replaced meanwhile (the worker failed during init, and the main thread took over from a fresh
    // snapshot that holds this change) answers nothing that matters.
    const current = () => !this.disposed && this.backend === backend

    this.styleWork = this.styleWork
      .then(async () => {
        const value = await answer

        if (current()) apply(value)
      })
      .catch((error: unknown) => {
        if (current() && (error as Error)?.name !== 'AbortError') this.mapStyle.reportError(error as Error)
      })
  }

  protected sendStyleCommands(commands: StyleCommand[]): void {
    this.enqueueStyleWork(
      backend => backend.updateStyle(commands),
      result => this.applyStyleResult(result),
    )
  }

  /** Redraws what a style change touched: tiles of the rebuilt sources, every region when the background or sources changed. */
  protected applyStyleResult(result: StyleUpdateResult): void {
    const previous = this.summary

    this.summary = result.summary
    for (const message of result.errors) this.mapStyle.reportError(new Error(message))

    const sources = sourcesToRebuild(result, previous)

    if (sources.size > 0) this.rebuildTiles(request => sources.has(request.sourceId))

    this.rebuildAreas(result)
    const redrawn = sourcesToRedraw(result, previous, sources)

    if (everyRegionChanged(previous, result.summary)) {
      this.markRegionsStale(() => true)
    } else if (redrawn.size > 0) {
      this.markRegionsStale(key => this.regionDrawsSource(key, redrawn) || (previous !== null && this.regionDrawsSource(key, redrawn, previous)))
    }

    this.rasterLayers.pruneLayers(new Set((result.summary.rasterLayers ?? []).map(layer => layer.id)))
    this.reportMissingImages(result.summary.missingBackgroundImages)
    this.reportMissingLayerTypes(result.summary)
    this.screenSymbols?.summaryChanged()
    this.extrusions?.summaryChanged()
    this.onSummaryChange?.(result.summary)
  }

  /** GeoJSON data changes: processes again only the tiles around what changed. */
  protected rebuildAreas(result: StyleUpdateResult): void {
    for (const { sourceId, rectangles, marginTiles } of result.rebuiltAreas ?? []) {
      if (rectangles?.length === 0) continue

      this.rebuildTiles(({ sourceId: tileSource, x, y, z }) => tileSource === sourceId && tileOverlapsWithMargin(x, y, z, rectangles, marginTiles))
    }
  }

  protected sendFeatureStates(states: Map<string, FeatureState | null>): void {
    const version = ++this.featureStateVersion

    for (const key of states.keys()) this.featureStateChangedAt.set(key, version)

    this.pruneFeatureStateChanges()
    const changes = [...states].map(([key, state]) => ({ key, state }))

    this.enqueueStyleWork(
      backend => backend.updateFeatureStates(changes),
      () => {
        // The slot colours arrived with the answer: redraw the regions using them. Baked features process their tiles again.
        const redraw = new Set<string>()
        const rebuild = new Set<string>()

        for (const key of states.keys()) {
          for (const loaded of this.featureBuckets.colors.get(key) ?? []) redraw.add(loaded.key)

          for (const loaded of this.featureBuckets.rebuild.get(key) ?? []) rebuild.add(loaded.key)
        }

        if (rebuild.size > 0) this.rebuildTiles(request => rebuild.has(bucketKey(request)))

        if (redraw.size > 0) this.redrawRegions(redraw, true)
      },
    )
  }

  /** Starts the backend again from a snapshot (a style change no command expresses), then redraws everything. */
  protected reloadStyle(): void {
    const snapshot = this.takeSnapshot()

    this.enqueueStyleWork(
      backend => backend.reload(snapshot),
      summary => {
        this.summary = summary
        this.rebuildTiles(() => true)
        this.markRegionsStale(() => true)
        this.screenSymbols?.summaryChanged()
        this.extrusions?.summaryChanged()
        this.onSummaryChange?.(summary)
      },
    )
  }

  /**
   * Discards the processed tiles that `matches` selects (in flight included), so they are processed again (from the
   * worker's raw tiles: nothing is fetched unless the worker forgot them), and redraws the regions drawing them.
   */
  protected rebuildTiles(matches: (request: TileRequest) => boolean, shapesOnly = false): void {
    if (this.disposed) return

    for (const key of [...this.buckets.keys()]) if (matches(parseBucketKey(key))) this.buckets.discard(key)

    this.screenSymbols?.refresh(matches)
    this.extrusions?.refresh(matches)
    this.markRegionsStale(key => {
      const { range, level } = parseRegionKey(key)

      return this.getRegionTiles(range, level).some(tile => matches(tile.request) && !(shapesOnly && tile.textOnly))
    })
  }

  /**
   * Redraws, with no processing, the regions that draw any of these buckets. `shapesOnly`: the change is in the
   * buckets' shapes (feature colours, images), so regions that draw them for labels only (their outer ring) are
   * skipped.
   */
  protected redrawRegions(bucketKeys: ReadonlySet<string>, shapesOnly = false): void {
    if (this.disposed || bucketKeys.size === 0) return

    this.markRegionsStale(key => {
      const { range, level } = parseRegionKey(key)

      return this.getRegionTiles(range, level).some(tile => bucketKeys.has(tile.key) && !(shapesOnly && tile.textOnly))
    })
  }

  /** Marks regions for a redraw in place next frame; loads and redraws in flight redraw once more when they end. */
  protected markRegionsStale(selects: (regionKey: string) => boolean): void {
    for (const key of this.regions.keys()) {
      if (!selects(key)) continue

      const work = this.loadingRegions.get(key) ?? this.recompositions.get(key)

      if (work !== undefined) work.stale = true
      // Loaded, or between the end of its load and the cache marking it loaded: redraw next frame.
      else if (this.regions.get(key) !== null || this.regions.isLoading(key)) this.staleRegions.add(key)
    }

    if (this.staleRegions.size > 0) this.compositor?.runBeforeNextRender(this.startRecompositions)
  }

  /** Whether a held region draws tiles of any of these sources, with the current summary or an earlier one. */
  protected regionDrawsSource(key: string, sources: ReadonlySet<string>, summary: MapStyleSummary | null = this.summary): boolean {
    const { range, level } = parseRegionKey(key)
    const current = this.summary

    this.summary = summary
    try {
      return this.getRegionTiles(range, level).some(tile => sources.has(tile.request.sourceId))
    } finally {
      this.summary = current
    }
  }

  /**
   * The zoom of a source's tiles drawn into a region at `level`: raster tiles of `tileSize` 256 come from one zoom
   * deeper than the 512-pixel map tiles, as in MapLibre. Not clamped to the source's zoom range.
   */
  protected sourceTileZoom(source: MapStyleSourceSummary, level: number): number {
    return Math.round(level + Math.log2(TILE_SIZE_PIXELS / (source.tileSizePixels ?? TILE_SIZE_PIXELS)))
  }

  /** Whether a source has tiles to draw at a region level: in its zoom range and, for raster sources, a layer drawn there. */
  protected sourceDrawnAt(source: MapStyleSourceSummary, level: number): boolean {
    if (this.sourceTileZoom(source, level) < source.minimumZoom) return false

    if ((source.type ?? 'vector') === 'vector') return true

    const zoom = Math.min(level, 24)

    return (this.summary?.rasterLayers ?? []).some(layer => layer.source === source.id && layer.paintByZoom[zoom] != null)
  }

  /** A raster source's bounds in normalised Web Mercator; null for the whole world. */
  protected getSourceRectangles(source: MapStyleSourceSummary): MercatorRectangle[] | null {
    if (source.bounds == null) return null

    let rectangles = this.sourceRectangles.get(source)

    if (rectangles === undefined) {
      const [westDegrees, southDegrees, eastDegrees, northDegrees] = source.bounds

      rectangles = boundsToMercatorRectangles({ westDegrees, southDegrees, eastDegrees, northDegrees })
      this.sourceRectangles.set(source, rectangles)
    }

    return rectangles
  }
}
