import type { Extrusions } from '../extrusions/Extrusions.js'
import type { MapStyle, SequencedStyleChange } from '../MapStyle.js'
import type { MapStyleBackend } from '../MapStyleBackend.js'
import type { RasterLayerRenderer } from '../raster/RasterLayerRenderer.js'
import type { RefCountedCache } from '../RefCountedCache.js'
import type { ScreenSymbols } from '../symbols/ScreenSymbols.js'
import { asError } from '../errors.js'
import { tileOverlapsWithMargin } from '../worker/rectangles.js'
import type {
  BackgroundPattern,
  FeatureState,
  ImageChange,
  MapStyleProcessorOptions,
  MapStyleSummary,
  StyleCommand,
  StyleUpdateResult,
  TileRequest,
} from '../worker/types.js'
import {
  bucketKey,
  everyRegionChanged,
  parseBucketKey,
  parseRegionKey,
  sourcesToRebuild,
  sourcesToRedraw,
  type LoadedBucket,
  type RegionTile,
} from '../mapStyleOverlaySupport.js'
import type { FeatureStateTracker } from './FeatureStateTracker.js'
import type { RegionTextures } from './RegionTextures.js'
import type { StyleImageRegistry } from './StyleImageRegistry.js'
import type { StyleLayerTypes } from './StyleLayerTypes.js'

/** The parts of a `MapStyleOverlay` its style changes reach. */
export interface MapStyleSyncOptions {
  /** The overlay: its summary (set here on each change), the style, and what draws apart from regions. */
  overlay: {
    summary: MapStyleSummary | null
    readonly isDisposed: boolean
    readonly mapStyle: MapStyle
    readonly screenSymbols: ScreenSymbols | null
    readonly extrusions: Extrusions | null
  }
  backend: () => MapStyleBackend | null
  /** The overlay's `requireBackend`, so a subclass override applies to every change sent. */
  requireBackend: () => MapStyleBackend
  /** The style as it is now, for a backend that starts again. */
  takeSnapshot: () => MapStyleProcessorOptions
  onSummaryChange: ((summary: MapStyleSummary) => void) | undefined
  buckets: RefCountedCache<LoadedBucket>
  styleImages: StyleImageRegistry
  layerTypes: StyleLayerTypes
  featureStates: FeatureStateTracker
  regionTextures: RegionTextures
  /** The overlay's `getRegionTiles`, so a subclass override decides which tiles a region draws. */
  regionTiles: (range: readonly number[], level: number) => RegionTile[]
  /** The overlay's `reportMissingImages`, so a subclass override sees every missing image. */
  reportMissingImages: (ids: readonly string[]) => void
  rasterLayers: RasterLayerRenderer
}

/** Whether any of these background patterns uses an image. */
const patternsUse = (patterns: ReadonlyArray<BackgroundPattern | null>, imageId: string): boolean => patterns.some(pattern => pattern?.imageId === imageId)

/**
 * Keeps a `MapStyleOverlay`'s backend in step with its style: sends the style's changes (commands, feature states,
 * layer types, images) in order, applies the answers, and discards the tiles and redraws the regions they touched.
 *
 * @internal
 */
export class MapStyleSync {
  /** The style change sequence the backend's snapshot covers: later changes are sent; −1 before the first. */
  protected snapshotSequence = -1

  /** Backend answers to style changes, applied in the order the changes were sent. */
  protected styleWork: Promise<void> = Promise.resolve()

  constructor(protected readonly options: MapStyleSyncOptions) {}

  /** A snapshot of the style up to `sequence` was handed to the backend. */
  snapshotTaken(sequence: number): void {
    this.snapshotSequence = sequence
  }

  /** Whether the backend runs and has its first snapshot: changes are sent from then on. */
  protected get sending(): boolean {
    return !this.options.overlay.isDisposed && this.options.backend() !== null && this.snapshotSequence >= 0
  }

  /** Sends the style's changes made after the backend's snapshot. */
  receive(changes: SequencedStyleChange[]): void {
    if (!this.sending) return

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

    if (commands.length > 0) {
      this.enqueue(
        backend => backend.updateStyle(commands),
        result => this.applyStyleResult(result),
      )
    }

    if (states.size > 0) this.sendFeatureStates(states)
  }

  /** Sends the current layer types to the backend; before it started, its snapshot carries them. */
  sendLayerTypes(): void {
    const { layerTypes, overlay } = this.options

    layerTypes.prune(overlay.isDisposed)
    if (!this.sending) return

    const descriptors = layerTypes.describe()

    this.enqueue(
      backend => backend.setLayerTypes(descriptors),
      result => {
        const drawnBefore = overlay.summary?.customLayerTypes.join('\u0000')

        this.applyStyleResult(result)
        // Reach and offscreen passes change only with the types the style draws.
        const drawnTypesChanged = result.summary.customLayerTypes.join('\u0000') !== drawnBefore

        if (result.rebuiltSources.length > 0 || drawnTypesChanged) this.options.regionTextures.markStale(() => true)
      },
    )
  }

  /** Runs `apply` with the backend's answer once the answers to earlier changes were applied. */
  protected enqueue<Value>(send: (backend: MapStyleBackend) => Promise<Value>, apply: (value: Value) => void): void {
    const backend = this.options.requireBackend()
    const answer = send(backend)

    answer.catch(() => {}) // a rejection is handled below, in order
    // A backend replaced meanwhile (the worker failed during init, and the main thread took over from a fresh
    // snapshot that holds this change) answers nothing that matters.
    const current = () => !this.options.overlay.isDisposed && this.options.backend() === backend

    this.styleWork = this.styleWork
      .then(async () => {
        const value = await answer

        if (current()) apply(value)
      })
      .catch((error: unknown) => {
        if (current() && asError(error)?.name !== 'AbortError') this.options.overlay.mapStyle.reportError(asError(error))
      })
  }

  /** Redraws what a style change touched: tiles of the rebuilt sources, every region when the background or sources changed. */
  protected applyStyleResult(result: StyleUpdateResult): void {
    const { overlay, regionTextures } = this.options
    const previous = overlay.summary

    overlay.summary = result.summary
    for (const message of result.errors) overlay.mapStyle.reportError(new Error(message))

    const sources = sourcesToRebuild(result, previous)

    if (sources.size > 0) this.rebuildTiles(request => sources.has(request.sourceId))

    this.rebuildAreas(result)
    const redrawn = sourcesToRedraw(result, previous, sources)

    if (everyRegionChanged(previous, result.summary)) {
      regionTextures.markStale(() => true)
    } else if (redrawn.size > 0) {
      regionTextures.markStale(
        key => this.regionDrawsSource(key, redrawn, result.summary) || (previous !== null && this.regionDrawsSource(key, redrawn, previous)),
      )
    }

    this.options.rasterLayers.pruneLayers(new Set((result.summary.rasterLayers ?? []).map(layer => layer.id)))
    this.options.reportMissingImages(result.summary.missingBackgroundImages)
    this.options.layerTypes.reportMissing(result.summary)
    this.summaryChanged(result.summary)
  }

  /** Tells what draws apart from regions, and the app, about a new summary. */
  protected summaryChanged(summary: MapStyleSummary): void {
    this.options.overlay.screenSymbols?.summaryChanged()
    this.options.overlay.extrusions?.summaryChanged()
    this.options.onSummaryChange?.(summary)
  }

  /** GeoJSON data changes: processes again only the tiles around what changed. */
  protected rebuildAreas(result: StyleUpdateResult): void {
    for (const { sourceId, rectangles, marginTiles } of result.rebuiltAreas ?? []) {
      if (rectangles?.length === 0) continue

      this.rebuildTiles(tile => tile.sourceId === sourceId && tileOverlapsWithMargin(tile, rectangles, marginTiles))
    }
  }

  protected sendFeatureStates(states: Map<string, FeatureState | null>): void {
    this.options.featureStates.record(states.keys())
    const changes = [...states].map(([key, state]) => ({ key, state }))

    this.enqueue(
      backend => backend.updateFeatureStates(changes),
      () => {
        // The slot colours arrived with the answer: redraw the regions using them. Baked features process their tiles again.
        const redraw = new Set<string>()
        const rebuild = new Set<string>()

        this.options.featureStates.collectBuckets(states.keys(), redraw, rebuild)
        if (rebuild.size > 0) this.rebuildTiles(request => rebuild.has(bucketKey(request)))

        if (redraw.size > 0) this.redrawRegions(redraw, true)
      },
    )
  }

  /** Starts the backend again from a snapshot (a style change no command expresses), then redraws everything. */
  protected reloadStyle(): void {
    const snapshot = this.options.takeSnapshot()

    this.enqueue(
      backend => backend.reload(snapshot),
      summary => {
        this.options.overlay.summary = summary
        this.rebuildTiles(() => true)
        this.options.regionTextures.markStale(() => true)
        this.summaryChanged(summary)
      },
    )
  }

  /**
   * Discards the processed tiles that `matches` selects (in flight included), so they are processed again (from the
   * worker's raw tiles: nothing is fetched unless the worker forgot them), and redraws the regions drawing them.
   */
  rebuildTiles(matches: (request: TileRequest) => boolean, shapesOnly = false): void {
    const { overlay, buckets } = this.options

    if (overlay.isDisposed) return

    for (const key of [...buckets.keys()]) if (matches(parseBucketKey(key))) buckets.discard(key)

    overlay.screenSymbols?.refresh(matches)
    overlay.extrusions?.refresh(matches)
    this.options.regionTextures.markStaleWhereTiles(tile => matches(tile.request) && !(shapesOnly && tile.textOnly))
  }

  /**
   * Redraws, with no processing, the regions that draw any of these buckets. `shapesOnly`: the change is in the
   * buckets' shapes (feature colours, images), so regions that draw them for labels only (their outer ring) are
   * skipped.
   */
  protected redrawRegions(bucketKeys: ReadonlySet<string>, shapesOnly = false): void {
    if (this.options.overlay.isDisposed || bucketKeys.size === 0) return

    this.options.regionTextures.markStaleWhereTiles(tile => bucketKeys.has(tile.key) && !(shapesOnly && tile.textOnly))
  }

  /** Whether a held region draws tiles of any of these sources with the style `summary` describes. */
  protected regionDrawsSource(key: string, sources: ReadonlySet<string>, summary: MapStyleSummary): boolean {
    const { range, level } = parseRegionKey(key)
    const { overlay } = this.options
    const current = overlay.summary

    overlay.summary = summary
    try {
      return this.options.regionTiles(range, level).some(tile => sources.has(tile.request.sourceId))
    } finally {
      overlay.summary = current
    }
  }

  /** Redraws what an image change touched: every region for the background pattern, else the tiles that used it. */
  applyImageChange(id: string, change: ImageChange, backgroundBefore: ReadonlyArray<BackgroundPattern | null>): void {
    const { overlay, buckets, styleImages, reportMissingImages } = this.options

    if (overlay.summary !== null) {
      overlay.summary.backgroundPatternByZoom = change.backgroundPatternByZoom
      overlay.summary.missingBackgroundImages = change.missingBackgroundImages
    }

    reportMissingImages(change.missingBackgroundImages)
    if (patternsUse(backgroundBefore, id) || patternsUse(change.backgroundPatternByZoom, id)) {
      this.options.regionTextures.markStale(() => true)
      if (!change.rebuild) return
    }

    this.pruneImageUsers()
    // Every bucket that used the image, cached or evicted, and buckets still processing: they may have read
    // the image before the change.
    const affected = new Set(styleImages.usersOf(id))

    for (const key of buckets.keys()) if (buckets.isPending(key)) affected.add(key)

    if (change.rebuild) {
      for (const key of affected) buckets.discard(key)

      // Labels facing the viewer hold their tiles' meshes: process them again for the icon's new place.
      overlay.screenSymbols?.refresh(request => affected.has(bucketKey({ ...request, symbols: true })))
    }

    // Patterns are shapes: regions that draw these tiles for their labels only are unaffected.
    this.redrawRegions(affected, true)
  }

  /**
   * Forgets image users that no held region draws and the bucket cache no longer holds, so the record stays the size
   * of the view. Cached buckets stay: a region can take one back without loading it (and recording it) again.
   */
  protected pruneImageUsers(): void {
    const drawn = new Set<string>(this.options.buckets.keys())

    this.options.regionTextures.collectDrawnTileKeys(drawn)
    this.options.styleImages.pruneUsers(drawn)
  }
}
