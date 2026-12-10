import { XYZTilesOverlay } from '3d-tiles-renderer/three/plugins'
import type { Vector4, Mesh } from 'three'
import { Color, OrthographicCamera, RenderTarget, Scene, type Vector3 } from 'three'
import { texture } from 'three/tsl'
import type { MeshBasicNodeMaterial } from 'three/webgpu'

import type { ImageryCompositor } from '../tiles/imagery/ImageryCompositor.js'
import type { StyleLayerTypeRegistry } from '../plugins/styleLayerTypes.js'
import { HeatmapLayers } from './heatmap/HeatmapLayers.js'
import { MapStyle, type SequencedStyleChange } from './MapStyle.js'
import { createVectorTileWorker, InlineMapStyleBackend, WorkerMapStyleBackend, type MapStyleBackend, type MapStyleBackendHost } from './MapStyleBackend.js'
import { RefCountedCache, type Lease } from './RefCountedCache.js'
import { Extrusions } from './extrusions/Extrusions.js'
import { ScreenSymbols } from './symbols/ScreenSymbols.js'
import {
  createBackgroundMaterial,
  createBackgroundPatternMaterial,
  createTextMaterial,
  FeatureColorTexture,
  GlyphAtlasTexture,
  ImageAtlasTexture,
  type ShapeMaterials,
} from './VectorTileMeshes.js'
import { RasterLayerRenderer } from './raster/RasterLayerRenderer.js'
import type { MercatorRectangle } from './worker/rectangles.js'
import {
  TILE_SIZE_PIXELS,
  type MapStyleProcessorOptions,
  type MapStyleSourceSummary,
  type MapStyleSummary,
  type StyleImage,
  type TileBucket,
  type TileRequest,
} from './worker/types.js'
import {
  type MapStyleOverlayOptions,
  type LoadedBucket,
  type RegionWork,
  type Recomposition,
  MEGABYTE_BYTES,
  type CustomLayerType,
  createOverlayShapeMaterials,
  createRegionQuad,
  defaultSpritePixelRatio,
  bucketKey,
  parseBucketKey,
} from './mapStyleOverlaySupport.js'

/** The state of a `MapStyleOverlay`: its style, backend, caches and GPU resources, and loading the style. */
export abstract class MapStyleOverlayState extends XYZTilesOverlay {
  protected abstract loadRegion(key: string, signal: AbortSignal): Promise<RenderTarget>

  protected abstract rebuildTiles(matches: (request: TileRequest) => boolean, shapesOnly?: boolean): void

  protected abstract readonly receiveStyleChanges: (changes: SequencedStyleChange[]) => void

  protected abstract recomposeStaleRegions(): void

  protected abstract recordImageUsers(bucketKey: string, images: readonly string[]): void

  protected abstract reportMissingImages(ids: readonly string[]): void

  protected abstract reportMissingLayerTypes(summary: MapStyleSummary): void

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

  protected readonly options: Required<
    Omit<
      MapStyleOverlayOptions,
      'baseUrl' | 'opacity' | 'onLoad' | 'onSummaryChange' | 'style' | 'images' | 'onStyleImageMissing' | 'symbols' | 'symbolFadeDurationSeconds' | 'extrusions'
    >
  > & {
    baseUrl: string | undefined
  }

  protected readonly onLoad: ((summary: MapStyleSummary) => void) | undefined

  protected readonly onStyleImageMissing: ((imageId: string) => void) | undefined
  /** Runtime images as last set; the worker's copy follows through `setImage`. */

  protected readonly images: Map<string, StyleImage>
  /** Whether a snapshot handed `images` to the backend: later changes are sent as messages. */

  protected imagesSent = false
  /** Settles when the backend is ready (or failed): image changes queue behind it, in order. */

  protected imageQueue: Promise<unknown>

  protected resolveBackendReady: () => void = () => {}
  /** Settles once the style has loaded and the backend started (or failed to), or the overlay is disposed. */

  protected readonly backendReady: Promise<void>
  /** Whether `backendReady` has settled. */

  protected backendSettled = false
  /**
   * Bucket keys that used each image id, recorded when buckets load and kept after they leave the cache, so
   * an image change still finds regions whose buckets were evicted. Pruned to tiles of held regions.
   */

  protected readonly imageUsers = new Map<string, Set<string>>()
  /** Missing image ids already reported, so each is reported once until it is added. */

  protected readonly reportedMissingImages = new Set<string>()
  /** The main thread copy of the worker's image atlas (patterns now, icons later), for custom layers that sample style images. */

  readonly imageAtlas = new ImageAtlasTexture()
  /** Shape materials by bucket kind: with or without patterns, with or without colour slots. */

  protected readonly shapeMaterials: ShapeMaterials

  protected readonly backgroundPattern: ReturnType<typeof createBackgroundPatternMaterial>

  protected readonly backgroundPatternMesh: Mesh

  protected readonly onSummaryChange: ((summary: MapStyleSummary) => void) | undefined

  protected readonly featureColors = new FeatureColorTexture()
  /** Loaded buckets drawing each feature with colour slots (redraw on a state change) or baked (process again). */

  protected readonly featureBuckets = { colors: new Map<string, Set<LoadedBucket>>(), rebuild: new Map<string, Set<LoadedBucket>>() }
  /** Feature-state messages sent to the backend so far, and when each feature last changed (in that count). */

  protected featureStateVersion = 0

  protected readonly featureStateChangedAt = new Map<string, number>()
  /** Tile requests in flight, by the feature-state version they were sent at (to prune `featureStateChangedAt`). */

  protected readonly inFlightVersions = new Map<number, number>()
  /** The style change sequence the backend's snapshot covers: later changes are sent; −1 before the first. */

  protected snapshotSequence = -1
  /** Backend answers to style changes, applied in the order the changes were sent. */

  protected styleWork: Promise<void> = Promise.resolve()

  protected unsubscribe: (() => void) | null = null
  /** Stops answering source queries (clusters) for the style. */

  protected detachSourceQueries: (() => void) | null = null

  protected backend: MapStyleBackend | null = null

  protected resolution = 256

  protected readonly atlas = new GlyphAtlasTexture()

  protected readonly textMaterial: MeshBasicNodeMaterial

  protected readonly backgroundColor: Vector4

  protected readonly backgroundMaterial: MeshBasicNodeMaterial

  protected readonly background: Mesh

  protected readonly scene = new Scene()

  protected readonly camera = new OrthographicCamera(0, 1, 1, 0, -1, 1)

  protected scratch: RenderTarget | null = null

  protected readonly buckets: RefCountedCache<LoadedBucket>

  protected readonly regions: RefCountedCache<RenderTarget>

  protected readonly queuedTargets = new Map<string, RenderTarget>()

  protected readonly waitedRegions = new Set<string>()
  /** First loads in flight, by region key. */

  protected readonly loadingRegions = new Map<string, RegionWork>()
  /** Redraws in flight, by region key. */

  protected readonly recompositions = new Map<string, Recomposition>()
  /** Loaded regions to redraw at the start of the next compositor frame. */

  protected readonly staleRegions = new Set<string>()

  protected readonly startRecompositions = (): void => this.recomposeStaleRegions()

  protected disposed = false
  /** Custom style layer types from plugins (`earth.styleLayerTypes`), handed over by `ImageOverlayPlugin`. */

  protected styleLayerTypes: StyleLayerTypeRegistry | null = null

  protected removeStyleDataListener: (() => void) | null = null

  protected unsubscribeLayerTypes: (() => void) | null = null

  protected layerTypesScheduled = false

  protected readonly customLayerTypes = new Map<string, CustomLayerType>()
  /** The built-in `heatmap` type: drawn like a plugin's offscreen layer, coloured per layer. */

  protected readonly heatmap = new HeatmapLayers()

  protected readonly warnedLayerTypes = new Set<string>()
  /** Where offscreen custom layers draw before they are composited (one per overlay, region-sized). */

  protected layerTarget: RenderTarget | null = null

  protected readonly placeholderLayerTarget = new RenderTarget(1, 1)

  protected readonly layerTexture = texture(this.placeholderLayerTarget.texture)

  protected readonly layerScene = new Scene()

  protected readonly compositeScene = new Scene()

  protected readonly clearColor = new Color()
  /** A region skipped a draw whose shader still compiles: regions wait (`COMPOSITION_DEFERRED`) until a compile settles. */

  protected waitingForCompile = false

  protected removeCompileListener: (() => void) | null = null
  /** Ranges of regions on visible terrain tiles, with how many visible tiles show each (`setRegionVisible`). */

  protected readonly visibleRegions = new Map<string, { range: number[]; count: number }>()
  /** Raster, hillshade and colour relief layers. */

  protected readonly rasterLayers = new RasterLayerRenderer()
  /** Each raster source's bounds in normalised Web Mercator, by its summary. */

  protected readonly sourceRectangles = new WeakMap<MapStyleSourceSummary, MercatorRectangle[] | null>()

  constructor({
    style,
    baseUrl,
    opacity = 1,
    requestHeaders = {},
    localFontFamily = 'sans-serif',
    maximumZoom = 20,
    createWorker = createVectorTileWorker,
    retainedTileBytes = 32 * MEGABYTE_BYTES,
    spritePixelRatio = defaultSpritePixelRatio(),
    images,
    symbols = 'screen',
    symbolFadeDurationSeconds,
    extrusions = '3d',
    onLoad,
    onSummaryChange,
    onStyleImageMissing,
  }: MapStyleOverlayOptions) {
    super({ url: 'map-style://{z}/{x}/{y}', levels: maximumZoom + 1, tileDimension: TILE_SIZE_PIXELS, projection: 'EPSG:3857', opacity })
    this.onLoad = onLoad
    this.onSummaryChange = onSummaryChange
    this.onStyleImageMissing = onStyleImageMissing
    this.options = { baseUrl, requestHeaders, localFontFamily, maximumZoom, createWorker, retainedTileBytes, spritePixelRatio }
    this.images = new Map(images)
    this.backendReady = new Promise<void>(resolve => {
      this.resolveBackendReady = resolve
    }).then(() => void (this.backendSettled = true))
    this.imageQueue = this.backendReady
    this.mapStyle = style instanceof MapStyle ? style : new MapStyle({ style, requestHeaders, ...(baseUrl !== undefined ? { baseUrl } : {}) })
    this.textMaterial = createTextMaterial(this.atlas)
    this.shapeMaterials = createOverlayShapeMaterials(this.featureColors, this.imageAtlas)
    this.backgroundPattern = createBackgroundPatternMaterial(this.imageAtlas)
    this.backgroundPatternMesh = createRegionQuad(this.backgroundPattern.material, -1)
    const background = createBackgroundMaterial()

    this.backgroundMaterial = background.material
    this.backgroundColor = background.color
    this.background = createRegionQuad(this.backgroundMaterial, -2)
    this.scene.matrixWorldAutoUpdate = true
    this.screenSymbols =
      symbols === 'screen' ? new ScreenSymbols(this, symbolFadeDurationSeconds === undefined ? {} : { fadeDurationSeconds: symbolFadeDurationSeconds }) : null
    this.extrusions = extrusions === '3d' ? new Extrusions(this) : null

    this.buckets = new RefCountedCache<LoadedBucket>({
      load: (key, signal) => this.loadBucket(key, signal),
      dispose: loaded => {
        this.disposeBucket(loaded)
      },
      getByteLength: loaded => loaded.bucket.byteLength,
      retainedBytes: retainedTileBytes,
    })
    this.regions = new RefCountedCache<RenderTarget>({
      load: (key, signal) => this.loadRegion(key, signal),
      dispose: (target, key) => {
        this.disposeRegion(target, key)
      },
    })
  }

  /** Processes a tile in the backend, again while it bakes a feature state changed since it was sent. */
  protected async loadBucket(key: string, signal: AbortSignal): Promise<LoadedBucket> {
    for (let attempt = 1; ; attempt++) {
      const sentVersion = this.featureStateVersion

      this.countInFlight(sentVersion, 1)
      let bucket: TileBucket

      try {
        bucket = await this.requireBackend().processTile(parseBucketKey(key), signal)
      } finally {
        this.countInFlight(sentVersion, -1)
      }

      // Started before a state change of a feature it bakes: process it again (the request now follows the change).
      const stale = bucket.rebuildFeatureKeys.some(feature => (this.featureStateChangedAt.get(feature) ?? 0) > bucket.featureStateVersion)

      if (stale && attempt < 3) continue

      // Still stale after three tries (states change faster than the tile processes): keep it, and process it
      // once more after the current changes settle.
      if (stale) queueMicrotask(() => this.rebuildTiles(request => bucketKey(request) === key))

      const loaded: LoadedBucket = { key, bucket, meshes: null }

      this.indexFeatures(loaded, true)
      this.recordImageUsers(key, bucket.images)
      this.reportMissingImages(bucket.missingImages)

      return loaded
    }
  }

  protected disposeBucket(loaded: LoadedBucket): void {
    this.indexFeatures(loaded, false)
    loaded.meshes?.dispose()
    this.rasterLayers.releaseTile(loaded.bucket.raster)
  }

  /** A region's texture leaves the cache: its redraw in flight stops. */
  protected disposeRegion(target: RenderTarget, key: string): void {
    const recomposition = this.recompositions.get(key)

    if (recomposition?.target === target) {
      recomposition.controller.abort(new DOMException('MapStyleSource: region released', 'AbortError'))
      this.recompositions.delete(key)
    }

    this.staleRegions.delete(key)
    target.dispose()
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
    this.reportMissingLayerTypes(this.summary)
    this.onLoad?.(this.summary)
    this.onSummaryChange?.(this.summary)
    this.screenSymbols?.summaryChanged()
    this.extrusions?.summaryChanged()
  }

  protected async initBackend(): Promise<void> {
    await this.mapStyle.load(typeof this.fetch === 'function' ? (url, init) => this.fetch(String(url), init) : undefined)
    if (this.disposed) return

    this.unsubscribe = this.mapStyle.subscribe(this.receiveStyleChanges)
    // A layer's metadata can name another symbol effect (after `setStyle`): the labels drawn pick it up.
    const onStyleData = () => this.screenSymbols?.styleChanged()

    this.mapStyle.addEventListener('styledata', onStyleData)
    this.removeStyleDataListener = () => this.mapStyle.removeEventListener('styledata', onStyleData)
    const host: MapStyleBackendHost = {
      onAtlasUpdate: update => this.atlas.apply(update),
      onFeatureColorUpdate: update => this.featureColors.apply(update),
      onImageAtlasUpdate: update => this.imageAtlas.apply(update),
      resolveResource: (request, signal) => this.mapStyle.resolveResource(request, signal),
    }
    const { createWorker } = this.options

    if (createWorker !== null && typeof Worker !== 'undefined') {
      try {
        const backend = new WorkerMapStyleBackend(createWorker(), host)

        this.backend = backend
        this.summary = await backend.init(this.takeSnapshot())
      } catch (error) {
        if (this.disposed) return

        console.warn(`MapStyleSource: the vector tile worker did not start, tiles are processed on the main thread. ${(error as Error).message}`)
        this.backend?.dispose()
        this.backend = null
      }
    }

    if (this.backend === null || this.summary === null) {
      const backend = new InlineMapStyleBackend(host)

      this.backend = backend
      // A fresh snapshot: changes sent to a worker that failed are in it
      this.summary = await backend.init(this.takeSnapshot())
    }

    if (this.disposed) return

    this.detachSourceQueries = this.mapStyle.attachSourceQueryHandler((sourceId, query) => this.requireBackend().querySource(sourceId, query))
    if (this.summary.skippedLayers.length > 0) {
      console.warn(
        `MapStyleSource: ${this.summary.skippedLayers.length} style layers are skipped: ${this.summary.skippedLayers.join(', ')}. ` +
          'An expression did not compile, or they read a source of the wrong kind (a hillshade needs a raster-dem source, a raster layer a raster source, the others a vector or GeoJSON source).',
      )
    }
  }

  /** The style as it is now, for the backend; changes made after it are sent as they come. */
  protected takeSnapshot(): MapStyleProcessorOptions {
    const snapshot = this.mapStyle.snapshot()

    this.snapshotSequence = this.mapStyle.sequence
    this.imagesSent = true

    return {
      style: snapshot.style,
      baseUrl: snapshot.baseUrl,
      requestHeaders: this.options.requestHeaders,
      localFontFamily: this.options.localFontFamily,
      featureStates: snapshot.featureStates,
      featureStateVersion: this.featureStateVersion,
      globalState: snapshot.globalState,
      transformsRequests: snapshot.transformsRequests,
      spritePixelRatio: this.options.spritePixelRatio,
      images: [...this.images],
      layerTypes: this.styleLayerTypes?.describe() ?? [],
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

  protected requireBackend(): MapStyleBackend {
    if (this.backend === null) throw new DOMException('MapStyleSource: disposed', 'AbortError')

    return this.backend
  }

  protected countInFlight(version: number, change: 1 | -1): void {
    const count = (this.inFlightVersions.get(version) ?? 0) + change

    if (count === 0) this.inFlightVersions.delete(version)
    else this.inFlightVersions.set(version, count)
  }

  /**
   * Forgets changes no tile in flight can have missed: a bucket is stale only for changes made after its request
   * was sent, and later requests reach the backend after the change.
   */
  protected pruneFeatureStateChanges(): void {
    let oldest = this.featureStateVersion

    for (const version of this.inFlightVersions.keys()) oldest = Math.min(oldest, version)

    for (const [key, version] of this.featureStateChangedAt) if (version <= oldest) this.featureStateChangedAt.delete(key)
  }

  protected indexFeatures(loaded: LoadedBucket, add: boolean): void {
    const { featureStateKeys, rebuildFeatureKeys } = loaded.bucket

    for (const [keys, index] of [
      [featureStateKeys, this.featureBuckets.colors],
      [rebuildFeatureKeys, this.featureBuckets.rebuild],
    ] as const) {
      for (const key of keys) {
        let set = index.get(key)

        if (add) {
          if (set === undefined) index.set(key, (set = new Set()))

          set.add(loaded)
        } else if (set !== undefined) {
          set.delete(loaded)
          if (set.size === 0) index.delete(key)
        }
      }
    }
  }
}
