import { XYZTilesOverlay } from '3d-tiles-renderer/three/plugins'
import type { RenderTarget, Texture, Vector3 } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

import type { GeographicBounds } from '../core/camera.js'
import type { StyleLayerTypeRegistry } from '../plugins/styleLayerTypes.js'
import type { SymbolEffectRegistry } from '../plugins/symbolEffects.js'
import { setRegionVisibleBalanced } from '../tiles/regionVisibility.js'
import type { COMPOSITION_DEFERRED, ImageryCompositor } from '../tiles/imagery/ImageryCompositor.js'
import type { GpuComposedOverlay } from '../tiles/imagery/XYZImageryOverlay.js'
import { Extrusions, type ExtrusionsHost } from './extrusions/Extrusions.js'
import { queryTilesWithBuildings } from './extrusions/buildingQueries.js'
import { MapStyle } from './MapStyle.js'
import { createVectorTileWorker, type MapStyleBackend } from './MapStyleBackend.js'
import { RefCountedCache, type Lease } from './RefCountedCache.js'
import { RasterLayerRenderer } from './raster/RasterLayerRenderer.js'
import { ScreenSymbols, type ScreenSymbolsHost } from './symbols/ScreenSymbols.js'
import { FeatureColorTexture, GlyphAtlasTexture, ImageAtlasTexture } from './VectorTileMeshes.js'
import { boundsToMercatorRectangles, tileOverlaps } from './worker/rectangles.js'
import {
  TILE_SIZE_PIXELS,
  type MapStyleProcessorOptions,
  type MapStyleSummary,
  type MercatorPoint,
  type RenderedSourceFeature,
  type SourceFeature,
  type StyleImage,
  type TileBucket,
  type TileRequest,
} from './worker/types.js'
import {
  bucketKey,
  defaultSpritePixelRatio,
  MEGABYTE_BYTES,
  parseBucketKey,
  regionKey,
  type LoadedBucket,
  type MapStyleOverlayOptions,
  type RegionContents,
  type RegionTile,
  type RenderedFeatureQueryOptions,
  type SourceFeatureQueryOptions,
} from './mapStyleOverlaySupport.js'
import { FeatureStateTracker } from './overlay/FeatureStateTracker.js'
import { RegionDrawer } from './overlay/RegionDrawer.js'
import { RegionTextures } from './overlay/RegionTextures.js'
import { RegionTileLayout } from './overlay/RegionTileLayout.js'
import { querySourceFeaturesInBounds, unknownSourceError } from './overlay/sourceFeatureQueries.js'
import { MapStyleSync } from './overlay/MapStyleSync.js'
import { StyleImageRegistry } from './overlay/StyleImageRegistry.js'
import { StyleLayerTypes } from './overlay/StyleLayerTypes.js'
import { startMapStyleBackend, warnSkippedLayers } from './overlay/startMapStyleBackend.js'

export {
  bucketKey,
  MAXIMUM_SOURCE_QUERY_TILES,
  sourceQueryTiles,
  type LoadedBucket,
  type MapStyleOverlayOptions,
  type RegionContents,
  type RegionTile,
  type RenderedFeatureQueryOptions,
  type SourceFeatureQueryOptions,
} from './mapStyleOverlaySupport.js'

/**
 * Renders a MapLibre style (vector tiles from XYZ, TileJSON or PMTiles) onto terrain tiles, on the GPU: tiles are
 * processed in a worker and drawn straight into each terrain region's texture, through the shared `ImageryCompositor`
 * under its per-frame budget. `invalidate` redraws changed regions in place, with no flicker and no hole. How it
 * draws (resolution, multisampling, the `XYZTilesOverlay` it extends): the `map-styles` skill.
 *
 * @example
 * ```ts
 * import { MapStyleOverlay } from '@earthkit/globe/vector'
 * import type { ImageOverlayPlugin } from '@earthkit/globe/tiles'
 *
 * declare const overlays: ImageOverlayPlugin
 *
 * // What <MapStyleSource> builds: the style's layers drawn onto the terrain, with labels and buildings.
 * const overlay = new MapStyleOverlay({
 *   style: 'https://example.com/style.json',
 *   symbols: 'screen',
 *   extrusions: '3d',
 *   onLoad: summary => console.info(summary),
 * })
 * overlays.addOverlay(overlay)
 * ```
 */
export class MapStyleOverlay extends XYZTilesOverlay implements GpuComposedOverlay, ScreenSymbolsHost, ExtrusionsHost {
  /** Set by `ImageOverlayPlugin` when the overlay is added to it. */
  compositor: ImageryCompositor | null = null

  /** The style's summary once loaded: sources, zoom ranges, background. */
  summary: MapStyleSummary | null = null

  /** The part of the canvas the imagery layer keeps (`Imagery.screenClip` sets it); labels and buildings read it. Default: all of it. */
  screenClipPlane?: Vector3

  declare imageSource: { init(): Promise<void>; tiling: unknown }

  /** Upstream `ImageOverlay.fetch`: goes through 3DTilesRenderer's download queue and `preprocessURL`. */
  declare fetch: (url: string, options?: RequestInit) => Promise<Response>

  /** The style this overlay draws; its changes reach the overlay as they are made. */
  readonly mapStyle: MapStyle

  /** Labels that face the viewer (`symbols: 'screen'`), or null when every label is draped. `Terrain` adds its object to the scene and updates it. */
  readonly screenSymbols: ScreenSymbols | null

  /** `fill-extrusion` layers standing in 3D (`extrusions: '3d'`), or null when they are draped. `Terrain` adds its object to the scene and updates it. */
  readonly extrusions: Extrusions | null

  /** The main thread copy of the worker's image atlas (patterns now, icons later), for custom layers that sample style images. */
  readonly imageAtlas = new ImageAtlasTexture()

  protected readonly options: Required<Pick<MapStyleOverlayOptions, 'requestHeaders' | 'localFontFamily' | 'maximumZoom' | 'createWorker' | 'spritePixelRatio'>>

  protected readonly onLoad: ((summary: MapStyleSummary) => void) | undefined

  protected readonly onSummaryChange: ((summary: MapStyleSummary) => void) | undefined

  protected resolveBackendReady: () => void = () => {}

  /** Settles once the style has loaded and the backend started (or failed to), or the overlay is disposed. */
  protected readonly backendReady: Promise<void>

  /** Whether `backendReady` has settled. */
  protected backendSettled = false

  protected backend: MapStyleBackend | null = null

  protected disposed = false

  protected resolution = 256

  protected readonly atlas = new GlyphAtlasTexture()

  protected readonly featureColors = new FeatureColorTexture()

  /** Raster, hillshade and colour relief layers. */
  protected readonly rasterLayers = new RasterLayerRenderer()

  /** Processed tiles, by bucket key: locked while a region, a label tile or a building tile draws them. */
  protected readonly buckets: RefCountedCache<LoadedBucket>

  /** Runtime images, the tiles using each, and the missing ones reported. */
  protected readonly styleImages: StyleImageRegistry

  /** Custom style layer types (plugins and `heatmap`). */
  protected readonly layerTypes = new StyleLayerTypes(() => this.sync.sendLayerTypes())

  protected readonly featureStates = new FeatureStateTracker()

  /** Which tiles each region draws. */
  protected readonly tileLayout = new RegionTileLayout(this.layerTypes)

  /** Region textures: their loads, redraws and visibility. */
  protected readonly regionTextures: RegionTextures

  /** Draws a region's contents into its texture (`drawRegion`). */
  protected readonly regionDrawer: RegionDrawer

  /** The style's changes, sent to the backend in order, and what they redraw. */
  protected readonly sync: MapStyleSync

  /** Stops following the style: its changes, its `styledata` events and its source queries. */
  protected readonly detachStyle: Array<() => void> = []

  constructor(options: MapStyleOverlayOptions) {
    const { style, baseUrl, opacity = 1, requestHeaders = {}, maximumZoom = 20, retainedTileBytes = 32 * MEGABYTE_BYTES, symbols = 'screen' } = options

    super({ url: 'map-style://{z}/{x}/{y}', levels: maximumZoom + 1, tileDimension: TILE_SIZE_PIXELS, projection: 'EPSG:3857', opacity })
    this.onLoad = options.onLoad
    this.onSummaryChange = options.onSummaryChange
    this.options = {
      requestHeaders,
      maximumZoom,
      localFontFamily: options.localFontFamily ?? 'sans-serif',
      createWorker: options.createWorker === undefined ? createVectorTileWorker : options.createWorker,
      spritePixelRatio: options.spritePixelRatio ?? defaultSpritePixelRatio(),
    }
    this.backendReady = new Promise<void>(resolve => {
      this.resolveBackendReady = resolve
    }).then(() => void (this.backendSettled = true))
    this.styleImages = new StyleImageRegistry(options.images, this.backendReady, options.onStyleImageMissing)
    this.mapStyle = style instanceof MapStyle ? style : new MapStyle({ style, requestHeaders, ...(baseUrl !== undefined ? { baseUrl } : {}) })
    const { symbolFadeDurationSeconds } = options

    this.screenSymbols =
      symbols === 'screen' ? new ScreenSymbols(this, symbolFadeDurationSeconds === undefined ? {} : { fadeDurationSeconds: symbolFadeDurationSeconds }) : null
    this.extrusions = (options.extrusions ?? '3d') === '3d' ? new Extrusions(this, () => this.sync.rebuildTiles(request => request.extrusions === true)) : null
    this.buckets = new RefCountedCache<LoadedBucket>({
      load: (key, signal) => this.loadBucket(key, signal),
      dispose: loaded => this.disposeBucket(loaded),
      getByteLength: loaded => loaded.bucket.byteLength,
      retainedBytes: retainedTileBytes,
    })
    this.regionTextures = new RegionTextures({
      overlay: this,
      resolution: () => this.resolution,
      tilesOf: (range, level) => this.getRegionTiles(range, level),
      buckets: this.buckets,
      draw: (renderer, compositor, output, region) => this.drawRegion(renderer, compositor, output, region),
    })
    const { atlas, featureColors, imageAtlas, layerTypes, rasterLayers } = this

    this.regionDrawer = new RegionDrawer({ overlay: this, atlas, featureColors, imageAtlas, layerTypes, rasterLayers })
    this.sync = new MapStyleSync({
      overlay: this,
      backend: () => this.backend,
      requireBackend: () => this.requireBackend(),
      takeSnapshot: () => this.takeSnapshot(),
      onSummaryChange: this.onSummaryChange,
      buckets: this.buckets,
      styleImages: this.styleImages,
      layerTypes,
      featureStates: this.featureStates,
      regionTextures: this.regionTextures,
      regionTiles: (range, level) => this.getRegionTiles(range, level),
      reportMissingImages: ids => this.reportMissingImages(ids),
      rasterLayers,
    })
  }

  /** Runtime images as last set (`setImage`). */
  protected get images(): Map<string, StyleImage> {
    return this.styleImages.images
  }

  /** Whether a snapshot handed `images` to the backend: later changes are sent as messages. */
  protected get imagesSent(): boolean {
    return this.styleImages.sent
  }

  protected set imagesSent(sent: boolean) {
    this.styleImages.sent = sent
  }

  /** When each feature's state last changed, in feature-state messages sent. */
  protected get featureStateChangedAt(): ReadonlyMap<string, number> {
    return this.featureStates.changedAt
  }

  // Upstream `TiledImageOverlay._init` would create a region source over the (unused) XYZ image source.
  async _init(): Promise<void> {
    try {
      await this.initBackend()
    } finally {
      this.resolveBackendReady()
    }

    if (this.disposed || this.summary === null) return

    await this.imageSource.init()
    if (this.disposed) return

    this.reportMissingImages(this.summary.missingBackgroundImages)
    this.layerTypes.reportMissing(this.summary)
    this.onLoad?.(this.summary)
    this.onSummaryChange?.(this.summary)
    this.screenSymbols?.summaryChanged()
    this.extrusions?.summaryChanged()
  }

  protected async initBackend(): Promise<void> {
    const { mapStyle } = this

    await mapStyle.load(typeof this.fetch === 'function' ? (url, init) => this.fetch(String(url), init) : undefined)
    if (this.disposed) return

    this.detachStyle.push(mapStyle.subscribe(changes => this.sync.receive(changes)))
    // A layer's metadata can name another symbol effect (after `setStyle`): the labels drawn pick it up.
    const onStyleData = () => this.screenSymbols?.styleChanged()

    mapStyle.addEventListener('styledata', onStyleData)
    this.detachStyle.push(() => mapStyle.removeEventListener('styledata', onStyleData))
    const summary = await startMapStyleBackend({
      createWorker: this.options.createWorker,
      host: {
        onAtlasUpdate: update => this.atlas.apply(update),
        onFeatureColorUpdate: update => this.featureColors.apply(update),
        onImageAtlasUpdate: update => this.imageAtlas.apply(update),
        resolveResource: (request, signal) => mapStyle.resolveResource(request, signal),
      },
      takeSnapshot: () => this.takeSnapshot(),
      setBackend: backend => void (this.backend = backend),
      isDisposed: () => this.disposed,
    })

    this.summary = summary
    if (this.disposed || summary === null) return

    this.detachStyle.push(mapStyle.attachSourceQueryHandler((sourceId, query) => this.requireBackend().querySource(sourceId, query)))
    warnSkippedLayers(summary)
  }

  /** The style as it is now, for the backend; changes made after it are sent as they come. */
  protected takeSnapshot(): MapStyleProcessorOptions {
    const snapshot = this.mapStyle.snapshot()

    this.sync.snapshotTaken(this.mapStyle.sequence)
    this.styleImages.sent = true

    return {
      style: snapshot.style,
      baseUrl: snapshot.baseUrl,
      requestHeaders: this.options.requestHeaders,
      localFontFamily: this.options.localFontFamily,
      featureStates: snapshot.featureStates,
      featureStateVersion: this.featureStates.version,
      globalState: snapshot.globalState,
      transformsRequests: snapshot.transformsRequests,
      spritePixelRatio: this.options.spritePixelRatio,
      images: [...this.styleImages.images],
      layerTypes: this.layerTypes.describe(),
      screenSymbols: this.screenSymbols !== null,
      extrusions: this.extrusions !== null,
    }
  }

  /** The glyph atlas the labels read (`ScreenSymbolsHost`). */
  get glyphAtlas(): GlyphAtlasTexture {
    return this.atlas
  }

  /** Deepest zoom tiles are laid out at (`ScreenSymbolsHost`). */
  get maximumZoom(): number {
    return this.options.maximumZoom
  }

  /** Locks a tile of labels facing the viewer in the tile cache (`ScreenSymbolsHost`). */
  acquireSymbolTile(request: TileRequest): Lease<LoadedBucket> {
    return this.buckets.acquire(bucketKey({ ...request, symbols: true }))
  }

  /** Locks a tile of 3D buildings in the tile cache (`ExtrusionsHost`). */
  acquireExtrusionTile(request: TileRequest): Lease<LoadedBucket> {
    return this.buckets.acquire(bucketKey({ ...request, extrusions: true }))
  }

  /**
   * The custom style layer types (plugins) to draw, or null for none. `ImageOverlayPlugin` calls it with
   * `earth.styleLayerTypes`. Changes reach the worker as they are made: layers of a new type appear, and
   * those of a removed one disappear, without fetching tiles again.
   */
  setStyleLayerTypes(registry: StyleLayerTypeRegistry | null): void {
    this.layerTypes.setRegistry(registry)
  }

  /**
   * The symbol effects (plugins) labels facing the viewer are drawn with, or null for none. `ImageOverlayPlugin`
   * calls it with `earth.symbolEffects`. Draped labels (`symbols: 'draped'`) keep the standard look.
   */
  setSymbolEffects(registry: SymbolEffectRegistry | null): void {
    this.screenSymbols?.setSymbolEffects(registry)
  }

  /** Smallest zoom whose 512-pixel tiles have at least `resolution` pixels across the range. */
  calculateLevel(range: number[]): number {
    const [minimumX = 0, minimumY = 0, maximumX = 0, maximumY = 0] = range
    const size = Math.max(maximumX - minimumX, maximumY - minimumY)
    const level = Math.ceil(Math.log2(this.resolution / (TILE_SIZE_PIXELS * size)) - 1e-6)

    return Math.min(Math.max(level, 0), this.options.maximumZoom)
  }

  hasContent(range: number[]): boolean {
    const summary = this.summary

    if (summary === null) return false

    const level = this.calculateLevel(range)
    const zoom = Math.min(level, summary.backgroundByZoom.length - 1)

    return (
      (summary.backgroundByZoom[zoom] ?? null) !== null ||
      (summary.backgroundPatternByZoom[zoom] ?? null) !== null ||
      summary.sources.some(source => this.tileLayout.sourceDrawnAt(summary, source, level))
    )
  }

  lockTexture(range: number[]): Promise<Texture> {
    return this.regionTextures.lock(regionKey(range, this.calculateLevel(range)))
  }

  // 3DTilesRenderer calls this when it starts waiting for the texture: draw it before preloads.
  getTexture(range: number[]): Promise<Texture | null> {
    return this.regionTextures.getTexture(regionKey(range, this.calculateLevel(range)))
  }

  releaseTexture(range: number[]): void {
    this.regionTextures.release(regionKey(range, this.calculateLevel(range)))
  }

  shouldSplit(range: number[]): boolean {
    return this.calculateLevel(range) < this.options.maximumZoom
  }

  setResolution(resolution: number): void {
    this.resolution = resolution
  }

  /**
   * Redraws the regions whose content may have changed within `bounds` (no argument: everywhere), for tiles
   * whose data changed on the server, for example. Cached tiles there are fetched and processed again, and
   * regions whose labels reach into the bounds redraw too. Each region keeps its current texture until the
   * new one replaces it. Calls within a frame are coalesced; redraws share the compositor's per-frame budget,
   * after first textures of visible tiles.
   */
  invalidate(bounds?: GeographicBounds): void {
    if (this.disposed) return

    const rectangles = bounds === undefined ? null : boundsToMercatorRectangles(bounds)

    this.backend?.invalidate(rectangles)
    this.sync.rebuildTiles(({ x, y, z }) => tileOverlaps(x, y, z, rectangles))
  }

  /**
   * The features drawn under a point or polygon (normalised Web Mercator), top-most first: labels, which draw above
   * every shape, then shapes from the top style layer down. Hits are tested against the tiles drawn there, at the
   * zoom the terrain is textured at, with line widths, circle radii and placed label boxes as drawn. Resolves to no
   * features before the style has loaded or where no texture is drawn yet. `screenBox` (CSS pixels: left, top,
   * right, bottom) is where the query lies on the screen, to hit the labels facing the viewer.
   */
  queryRenderedFeatures(
    geometry: readonly MercatorPoint[],
    options: RenderedFeatureQueryOptions = {},
    screenBox?: readonly [number, number, number, number],
  ): Promise<RenderedSourceFeature[]> {
    const backend = this.backend

    if (this.disposed || backend === null || this.summary === null || geometry.length === 0) return Promise.resolve([])

    const tiles = queryTilesWithBuildings(this.regionTextures.queryTiles(geometry), this.extrusions, geometry)
    const tolerancePixels = Math.max(0, options.tolerancePixels ?? 0)
    const screenLabels =
      screenBox === undefined || this.screenSymbols === null || this.opacity <= 0 ? [] : this.screenSymbols.hitScreenLabels(screenBox, tolerancePixels)

    if (tiles.length === 0 && screenLabels.length === 0) return Promise.resolve([])

    return backend.queryRenderedFeatures({
      screenLabels,
      geometry: geometry.map(({ x, y }) => ({ x, y })),
      tiles,
      layers: options.layers === undefined ? null : [...options.layers],
      filter: options.filter ?? null,
      tolerancePixels,
    })
  }

  /**
   * Every feature of a style source in the tiles drawn now (MapLibre's `querySourceFeatures`), drawn by a layer or
   * not. A feature crossing tiles is listed once per tile, its geometry clipped to each.
   */
  querySourceFeatures(sourceId: string, options: SourceFeatureQueryOptions = {}): Promise<SourceFeature[]> {
    if (options.bounds !== undefined) {
      return querySourceFeaturesInBounds({ overlay: this, backend: () => this.backend, sourceId, bounds: options.bounds, options })
    }

    const backend = this.backend

    if (this.disposed || backend === null || this.summary === null) return Promise.resolve([])

    const unknownSource = unknownSourceError(this.mapStyle, sourceId)

    if (unknownSource !== null) return Promise.reject(unknownSource)

    const tiles = this.regionTextures.loadedSourceTiles(sourceId)

    if (tiles.length === 0) return Promise.resolve([])

    return backend.querySourceFeatures({ sourceId, sourceLayer: options.sourceLayer ?? null, filter: options.filter ?? null, tiles })
  }

  /** Settles once the style has loaded and the backend started (or failed to), or the overlay is disposed. */
  whenBackendReady(): Promise<void> {
    return this.backendReady
  }

  /** Whether the style has loaded and the backend started, or failed to (then `summary` stays null), or it is disposed. */
  get isBackendSettled(): boolean {
    return this.backendSettled
  }

  // 3DTilesRenderer tells which regions the visible terrain tiles show; a region stays locked (and loaded) while its
  // tile is only cached, so being loaded does not mean being drawn.
  setRegionVisible(range: number[] | null, visible: boolean): void {
    setRegionVisibleBalanced(this, range, visible)
    if (range !== null) this.regionTextures.setVisible(range, visible)
  }

  /** Whether an image of this id exists: added at runtime, or in the style's sprites once loaded. */
  hasImage(id: string): boolean {
    return this.styleImages.images.has(id) || (this.summary?.spriteImageIds.includes(id) ?? false)
  }

  /**
   * Adds, replaces (`image`) or removes (`null`) a runtime image, and redraws what uses it: regions whose tiles
   * use it (rebuilt when it appeared, disappeared or changed size, only redrawn otherwise), or every region when
   * the background pattern does. Resolves once the change is applied in the worker.
   */
  setImage(id: string, image: StyleImage | null): Promise<void> {
    if (this.disposed) return Promise.resolve()

    return this.styleImages.set(id, image, async () => {
      const backend = this.backend

      if (backend === null || this.disposed || this.summary === null) return

      const backgroundBefore = this.summary.backgroundPatternByZoom
      const change = await backend.setImage(id, image)

      if (!this.disposed) this.sync.applyImageChange(id, change, backgroundBefore)
    })
  }

  /** Reports image ids not reported since they were last added. */
  protected reportMissingImages(ids: readonly string[]): void {
    this.styleImages.reportMissing(ids)
  }

  /** Regions waiting to be redrawn after `invalidate`, or being redrawn. `Earth.inspect()` reports the sum. */
  get recompositionsPending(): number {
    return this.regionTextures.pending
  }

  /** Whether `dispose` was called. */
  get isDisposed(): boolean {
    return this.disposed
  }

  /** Stops the worker and frees every texture and mesh. Call after removing the layer. */
  dispose(): void {
    this.disposed = true
    this.resolveBackendReady() // queries waiting for the style give up
    this.screenSymbols?.dispose()
    this.extrusions?.dispose()
    for (const detach of this.detachStyle.splice(0)) detach()

    this.layerTypes.dispose()
    this.regionTextures.dispose()
    this.buckets.dispose()
    this.backend?.dispose()
    this.backend = null
    this.regionDrawer.dispose()
    this.atlas.dispose()
    this.imageAtlas.dispose()
    this.featureColors.dispose()
    this.rasterLayers.dispose()
  }

  protected requireBackend(): MapStyleBackend {
    if (this.backend === null) throw new DOMException('MapStyleSource: disposed', 'AbortError')

    return this.backend
  }

  /** Processes a tile in the backend, again while it bakes a feature state changed since it was sent. */
  protected async loadBucket(key: string, signal: AbortSignal): Promise<LoadedBucket> {
    for (let attempt = 1; ; attempt++) {
      const bucket = await this.processTile(key, signal)
      // Started before a state change of a feature it bakes: process it again (the request now follows the change).
      const stale = this.featureStates.isStale(bucket)

      if (stale && attempt < 3) continue

      // Still stale after three tries (states change faster than the tile processes): keep it, and process it
      // once more after the current changes settle.
      if (stale) queueMicrotask(() => this.sync.rebuildTiles(request => bucketKey(request) === key))

      const loaded: LoadedBucket = { key, bucket, meshes: null }

      this.featureStates.index(loaded, true)
      this.styleImages.recordUsers(key, bucket.images)
      this.reportMissingImages(bucket.missingImages)

      return loaded
    }
  }

  /** Processes a tile once, counted in flight at the feature-state version it is sent at. */
  protected async processTile(key: string, signal: AbortSignal): Promise<TileBucket> {
    const sentVersion = this.featureStates.beginRequest()

    try {
      return await this.requireBackend().processTile(parseBucketKey(key), signal)
    } finally {
      this.featureStates.endRequest(sentVersion)
    }
  }

  protected disposeBucket(loaded: LoadedBucket): void {
    this.featureStates.index(loaded, false)
    loaded.meshes?.dispose()
    this.extrusions?.disposeBuildings(loaded.bucket.extrusions ?? null)
    this.rasterLayers.releaseTile(loaded.bucket.raster)
  }

  /** Vector tiles under a region at its zoom, plus a ring of neighbours for labels crossing its edges. */
  protected getRegionTiles(range: readonly number[], level: number): RegionTile[] {
    return this.tileLayout.tiles(this.summary, range, level)
  }

  /** Draws a region into `output` (its texture); subclasses may draw it otherwise. */
  protected drawRegion(
    renderer: WebGPURenderer,
    compositor: ImageryCompositor,
    output: RenderTarget,
    region: RegionContents,
  ): void | typeof COMPOSITION_DEFERRED {
    return this.regionDrawer.draw(renderer, compositor, output, region)
  }
}
