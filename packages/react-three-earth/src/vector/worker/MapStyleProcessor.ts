import type { WorkerLayerTypeDescriptor } from '../../plugins/styleLayerTypes.js'
import { loadLayerTypes } from './customLayers.js'
import { processDrapedTile } from './drapedTile.js'
import { processExtrusionTile } from './extrusionTile.js'
import { FeatureQueries, sortQueryHits } from './featureQueries.js'
import { FeatureColorTable } from './featureState.js'
import { GeoJsonTileSource } from './geoJsonSource.js'
import { GlyphProvider } from './glyphs.js'
import { NO_STATE, StyleState, type MapStyleProcessorHooks, type StyleStateOptions } from './styleState.js'
import { RawTileCache } from './rawTileCache.js'
import { decodeImageInBrowser, StyleImages } from './sprites.js'
import { decodeRasterImageInBrowser, decodeRasterTile, rasterTileByteLength, type DemEncoding, type DemSourceSpecification } from '../raster/rasterTiles.js'
import { ScreenSymbolLayout } from './screenSymbolTile.js'
import { ShapeLayers } from './shapeLayers.js'
import { GlobalState } from './globalState.js'
import { applyCommand, addReorderedSources, layerOrderBySource, type CommandBatch, type CommandContext } from './styleCommands.js'
import { copyStyleDocument, type StyleDocument } from './styleDocument.js'
import { assignLayerOrder, compileStyleLayer, type CompiledStyleLayer, type StyleLayerSpecification } from './styleLayers.js'
import { StyleSources } from './styleSources.js'
import { backgroundPatterns, computeSummary, emptySummary } from './styleSummary.js'
import { collectScreenSymbols, loadCandidateGlyphs } from './symbolCandidates.js'
import { symbolMeshByteLength } from './symbols.js'
import { tileUnitsPerPixel } from './tileGeometry.js'
import { isRasterTileProvider, type RasterTileProvider, type VectorTileLike } from './tileProviders.js'
import { resolveTemplate, type ResourceFetch, type VectorSourceSpecification } from './tileSources.js'
import type {
  AtlasUpdate,
  FeatureColorUpdate,
  FeatureStateChange,
  GeoJsonSourceQuery,
  ImageAtlasUpdate,
  ImageChange,
  MapStyleProcessorOptions,
  MapStyleSummary,
  RasterTileData,
  RenderedFeatureQuery,
  RenderedSourceFeature,
  SourceFeature,
  SourceFeatureQuery,
  StyleCommand,
  StyleImage,
  StyleUpdateResult,
  TileBucket,
  TileRequest,
} from './types.js'
import type { MercatorRectangle } from './rectangles.js'

export type { MapStyleProcessorHooks } from './styleState.js'
export { resolveTokens } from './layerProperties.js'

/** A bucket with nothing drawn, stamped with the feature-state version a tile started at. */
const emptyBucket = (featureStateVersion: number): TileBucket => ({
  shapes: null,
  text: null,
  layers: [],
  atlas: null,
  images: [],
  missingImages: [],
  featureStateKeys: [],
  rebuildFeatureKeys: [],
  featureStateVersion,
  byteLength: 0,
})

const headersToRecord = (headers: HeadersInit | undefined): Record<string, string> => {
  if (headers === undefined) return {}

  if (headers instanceof Headers) return Object.fromEntries(headers.entries())

  if (Array.isArray(headers)) return Object.fromEntries(headers)

  return { ...headers } as Record<string, string>
}

interface GlyphProviderInputs {
  document: StyleDocument
  options: StyleStateOptions
  hooks: MapStyleProcessorHooks
  glyphRoute: { processor: MapStyleProcessor }
}

/**
 * The glyph provider of a processor: the previous processor's after a reload with the same glyph options (buckets still
 * on screen point at its atlas), else a new one on the previous atlas. It fetches through `glyphRoute`'s processor, so a
 * provider reused by later reloads keeps no old processor alive.
 */
const glyphProviderFor = ({ document, options, hooks, glyphRoute }: GlyphProviderInputs, previous?: GlyphProvider) => {
  const glyphOptions = {
    glyphsUrl: document.glyphs === undefined ? null : resolveTemplate(document.glyphs, options.baseUrl),
    requestHeaders: options.requestHeaders,
    localFontFamily: options.localFontFamily,
    fetch: ((url: string, init: RequestInit) => glyphRoute.processor.fetchResource(url, init ?? {}, 'Glyphs')) as typeof fetch,
    ...(hooks.drawLocalGlyph !== undefined ? { drawLocalGlyph: hooks.drawLocalGlyph } : {}),
  }

  if (previous?.matches(glyphOptions) === true) return previous

  return new GlyphProvider({ ...glyphOptions, ...(previous ? { atlas: previous.atlas } : {}) })
}

/**
 * Turns vector tiles into triangles for one MapLibre style: fetches tiles (XYZ, TileJSON or PMTiles),
 * evaluates the style's filters and properties per feature, tessellates fills, lines and circles, and lays
 * out text labels with SDF glyphs. Runs in a worker; pure enough to run on the main thread or in Node.
 *
 * The style can change after it loaded (`applyCommands`), as can feature-state (`applyFeatureStates`) and
 * `global-state` values; each answers what the main thread must redraw.
 */
export class MapStyleProcessor {
  summary: MapStyleSummary = emptySummary()
  /** The style, its compiled layers, sources and feature states, as the collaborators below read them. */
  protected readonly style: StyleState
  /** Which processor the glyph provider fetches through; shared with the processors that reload this one. */
  protected readonly glyphRoute: { processor: MapStyleProcessor }
  /** The processor this one reloads, until `load` took what it reuses. */
  protected previous: MapStyleProcessor | undefined
  /** Feature-state messages applied so far (stamped on buckets, to spot tiles started before a change). */
  protected featureStateVersion = 0
  protected readonly globalState = new GlobalState()
  protected readonly networkFetch: typeof fetch
  protected layerTypeWork: Promise<unknown> = Promise.resolve()
  /** The types the plugins registered, loaded or not. */
  protected registeredLayerTypes = new Set<string>()
  /** Fetches through `transformRequest` and protocols when the main thread asks for it. */
  readonly fetchResource: ResourceFetch = (url, init, kind) => this.resolveAndFetch(url, init, kind)
  protected readonly sources: StyleSources
  protected readonly rawTiles: RawTileCache
  protected readonly shapes: ShapeLayers
  protected readonly queries: FeatureQueries

  protected constructor({ style, ...options }: MapStyleProcessorOptions, hooks: MapStyleProcessorHooks, previous?: MapStyleProcessor) {
    const document = copyStyleDocument(style)

    this.networkFetch = hooks.fetch ?? globalThis.fetch.bind(globalThis)
    for (const [name, value] of Object.entries(options.globalState ?? {})) this.globalState.overrides.set(name, value)

    this.globalState.refresh(document.state ?? {})
    this.featureStateVersion = options.featureStateVersion ?? 0
    // The previous processor keeps serving glyphs until this one has loaded (`create`).
    this.glyphRoute = previous?.glyphRoute ?? { processor: this as MapStyleProcessor }
    this.style = new StyleState({
      document,
      options,
      hooks,
      // After a reload, glyphs and colour slots keep their place: buckets still on screen point at them.
      glyphs: glyphProviderFor({ document, options, hooks, glyphRoute: this.glyphRoute }, previous?.style.glyphs),
      colorTable: previous?.style.colorTable ?? new FeatureColorTable(),
    })
    for (const [key, state] of options.featureStates ?? []) this.style.featureStates.set(key, state)

    this.previous = previous
    // Worker modules already imported stay loaded across a reload.
    if (previous !== undefined) this.style.layerTypes = previous.style.layerTypes

    this.sources = new StyleSources(this.style, this.fetchResource)
    this.rawTiles = new RawTileCache(this.style.fetchers)
    this.shapes = new ShapeLayers(this.style)
    this.queries = new FeatureQueries(this.style, this.rawTiles, request => this.processTile(request))
  }

  static async create(options: MapStyleProcessorOptions, hooks: MapStyleProcessorHooks = {}, previous?: MapStyleProcessor): Promise<MapStyleProcessor> {
    const processor = new MapStyleProcessor(options, hooks, previous)

    await processor.load()
    processor.glyphRoute.processor = processor

    return processor
  }

  protected async load(): Promise<void> {
    const errors: string[] = []
    const { style } = this

    this.registeredLayerTypes = new Set((style.options.layerTypes ?? []).map(descriptor => descriptor.type))
    style.layerTypes = await loadLayerTypes(style.options.layerTypes ?? [], style.layerTypes)
    style.layers = this.compileLayers({ customTypes: style.layerTypes })
    const used = this.sources.usedSources()
    const imagesLoad = this.loadImages()

    await Promise.all(
      Object.keys(style.document.sources)
        .filter(id => used.has(id))
        .map(id => this.sources.load(id, errors)),
    )
    style.images = await imagesLoad
    this.summary = this.computeSummary()
  }

  /** Compiles every layer of the document, in order, skipping those that fail. */
  protected compileLayers(options: Parameters<typeof compileStyleLayer>[3]): CompiledStyleLayer[] {
    const { document } = this.style
    const layers = document.layers.flatMap((layer, index) => compileStyleLayer(layer as StyleLayerSpecification, index, this.globalState.values, options) ?? [])

    assignLayerOrder(layers, document.layers as StyleLayerSpecification[])

    return layers
  }

  protected computeSummary(): MapStyleSummary {
    return computeSummary(this.style, this.sources, this.registeredLayerTypes)
  }

  /** Sprite sheets and runtime images. A reload with the same sprite keeps the previous images and atlas places. */
  protected async loadImages(): Promise<StyleImages> {
    const previous = this.previous
    const { document, options, hooks } = this.style

    this.previous = undefined // let it be collected
    if (
      previous !== undefined &&
      JSON.stringify(previous.style.document.sprite) === JSON.stringify(document.sprite) &&
      previous.style.options.spritePixelRatio === options.spritePixelRatio
    ) {
      return previous.style.images
    }

    const fetchSprite = ((url: string, init?: RequestInit) =>
      this.fetchResource(url, init ?? {}, /\.json(\?|#|$)/.test(url) ? 'SpriteJSON' : 'SpriteImage')) as typeof fetch

    const images = await StyleImages.load({
      sprite: document.sprite,
      baseUrl: options.baseUrl,
      pixelRatio: options.spritePixelRatio ?? 1,
      requestHeaders: options.requestHeaders,
      fetch: fetchSprite,
      images: options.images ?? [],
      ...(hooks.decodeImage !== undefined ? { decodeImage: hooks.decodeImage } : {}),
    })

    return images
  }

  /**
   * Replaces the custom layer types (plugins) and recompiles every layer, keeping the raw tiles. Answers the
   * sources whose tiles must be processed again: those of layers whose type came, went or changed.
   */
  setLayerTypes(descriptors: readonly WorkerLayerTypeDescriptor[]): Promise<StyleUpdateResult> {
    // One at a time, in the order sent: a later change must not be overwritten by an earlier one still importing.
    const result = this.layerTypeWork.then(() => this.replaceLayerTypes(descriptors))

    this.layerTypeWork = result.catch(() => {})

    return result
  }

  protected async replaceLayerTypes(descriptors: readonly WorkerLayerTypeDescriptor[]): Promise<StyleUpdateResult> {
    const { style } = this
    const before = style.layerTypes
    const after = await loadLayerTypes(descriptors, before)
    const changed = new Set([...before.keys(), ...after.keys()].filter(type => before.get(type) !== after.get(type)))
    const orderBefore = layerOrderBySource(style.layers)

    style.layerTypes = after
    this.registeredLayerTypes = new Set(descriptors.map(descriptor => descriptor.type))
    const errors: string[] = []

    style.layers = this.compileLayers({ onError: message => errors.push(message), customTypes: after })
    const rebuilt = new Set<string>()

    for (const layer of style.document.layers) if (changed.has(layer.type) && layer.source !== undefined) rebuilt.add(layer.source)

    // A custom layer coming or going renumbers the draw groups of every source after it.
    addReorderedSources(orderBefore, layerOrderBySource(style.layers), rebuilt)
    await Promise.all([...this.sources.usedSources()].filter(id => !style.fetchers.has(id)).map(id => this.sources.load(id, errors)))
    this.summary = this.computeSummary()

    return { summary: this.summary, rebuiltSources: [...rebuilt], errors }
  }

  /**
   * Applies style commands (the main thread validated them). Answers the new summary and the sources whose tiles
   * must be processed again: the sources of changed layers, and those whose layer order or groups moved.
   */
  async applyCommands(commands: readonly StyleCommand[]): Promise<StyleUpdateResult> {
    const { style } = this
    const before = layerOrderBySource(style.layers)
    const batch: CommandBatch = { layers: [...style.layers], rebuilt: new Set(), sourceLoads: [], errors: [], areas: [] }
    const context: CommandContext = { style, sources: this.sources, rawTiles: this.rawTiles, globalState: this.globalState }

    for (const command of commands) {
      try {
        applyCommand(context, command, batch)
      } catch (error) {
        const message = `MapStyleSource: ${command.command} failed: ${(error as Error).message}`

        console.warn(message)
        batch.errors.push(message)
      }
    }

    assignLayerOrder(batch.layers, style.document.layers as StyleLayerSpecification[])
    batch.layers.sort((first, second) => first.index - second.index)
    style.layers = batch.layers
    // Sources a new layer reads start loading now
    for (const id of this.sources.usedSources()) if (!style.fetchers.has(id)) batch.sourceLoads.push(this.sources.load(id, batch.errors))

    addReorderedSources(before, layerOrderBySource(style.layers), batch.rebuilt)
    await Promise.all(batch.sourceLoads)
    this.summary = this.computeSummary()
    const rebuiltAreas = batch.areas.filter(area => !batch.rebuilt.has(area.sourceId))

    return { summary: this.summary, rebuiltSources: [...batch.rebuilt], errors: batch.errors, ...(rebuiltAreas.length > 0 ? { rebuiltAreas } : {}) }
  }

  /**
   * Answers a question about a source: the clusters of a `geojson` source. Loads the source first when no layer
   * reads it.
   */
  async querySource(sourceId: string, query: GeoJsonSourceQuery): Promise<unknown> {
    const errors: string[] = []

    if (!this.style.fetchers.has(sourceId)) await this.sources.load(sourceId, errors)

    const provider = this.style.fetchers.get(sourceId)

    if (provider instanceof GeoJsonTileSource) return provider.query(query)

    const type = this.style.document.sources[sourceId]?.type

    if (type === undefined) throw new Error(`GeoJsonSource: there is no source "${sourceId}" in the style; use a source id from getStyle().sources.`)

    if (type !== 'geojson') throw new Error(`GeoJsonSource: source "${sourceId}" is a ${type} source; clusters belong to geojson sources.`)

    throw new Error(errors[0] ?? `GeoJsonSource: source "${sourceId}" did not load.`)
  }

  /**
   * Applies feature-state changes: re-evaluates the colour slots of the changed features (sent with
   * `takeFeatureColorUpdate`). Tiles whose features' state changes geometry are found by the main thread, which
   * knows which buckets hold which features.
   */
  applyFeatureStates(changes: readonly FeatureStateChange[]): void {
    this.featureStateVersion++
    for (const { key, state } of changes) {
      if (state === null) this.style.featureStates.delete(key)
      else this.style.featureStates.set(key, state)

      this.style.colorTable.updateFeature(key, state ?? NO_STATE)
    }
  }

  /** Slot colours changed since the last call. Send them with (and before) the next result. */
  takeFeatureColorUpdate(): FeatureColorUpdate | null {
    return this.style.colorTable.takeUpdate()
  }

  /** Glyph atlas changes since the last call. Send them with (and before) the next bucket. */
  takeAtlasUpdate(): AtlasUpdate | null {
    return this.style.glyphs.atlas.takeUpdate()
  }

  /** Image atlas changes since the last call. Send them with (and before) the next result. */
  takeImageAtlasUpdate(): ImageAtlasUpdate | null {
    return this.style.images.atlas.takeUpdate()
  }

  /**
   * Adds or replaces (`image`) or removes (`null`) a runtime image. Tiles processed from now on use it; the
   * answer says whether tiles processed before must be rebuilt or only redrawn.
   */
  setImage(id: string, image: StyleImage | null): ImageChange {
    const rebuild = this.style.images.set(id, image)

    Object.assign(this.summary, backgroundPatterns(this.style))

    return { rebuild, backgroundPatternByZoom: this.summary.backgroundPatternByZoom, missingBackgroundImages: this.summary.missingBackgroundImages }
  }

  /** Tessellates one tile. The bucket's `atlas` is left null: the caller attaches `takeAtlasUpdate()`. */
  async processTile(request: TileRequest, signal?: AbortSignal): Promise<TileBucket> {
    signal?.throwIfAborted()
    const sourceType = this.style.source(request.sourceId)?.type

    if (sourceType === 'raster' || sourceType === 'raster-dem') return this.processRasterTile(request, signal)

    const tile = await this.rawTiles.getTile(request, signal)

    signal?.throwIfAborted()
    // From here to the end of the feature loop nothing awaits: states read there are those of this version.
    const empty = emptyBucket(this.featureStateVersion)

    if (tile === null) return empty

    if (request.symbols === true) return this.processSymbolTile(tile, request, empty, signal)

    if (request.extrusions === true) return processExtrusionTile(this.style, tile, request, empty)

    return processDrapedTile({ style: this.style, shapes: this.shapes, queries: this.queries }, { tile, request, empty, signal })
  }

  /** Fetches and decodes a raster or elevation tile; a missing tile (404) is an empty bucket. */
  protected async processRasterTile(request: TileRequest, signal?: AbortSignal): Promise<TileBucket> {
    const empty: TileBucket = { ...emptyBucket(this.featureStateVersion), raster: null }
    const { sourceId } = request

    // A source removed and added back in one batch is loading again: wait for it rather than answer an empty tile.
    await this.sources.pending(sourceId)
    signal?.throwIfAborted()
    const fetcher = this.style.fetchers.get(sourceId)
    const source = this.style.source(sourceId)

    if (!isRasterTileProvider(fetcher) || source === undefined) return empty

    const bytes = await this.rawTiles.getRasterBytes(request, fetcher, signal)

    signal?.throwIfAborted()
    if (bytes === null) return empty

    const raster = await this.decodeRaster(request, bytes, source, fetcher)

    return raster === null ? empty : { ...empty, raster, byteLength: rasterTileByteLength(raster) }
  }

  /** A raster tile's pixels; null for bytes that are not an image, reported once per source. */
  protected async decodeRaster(
    { sourceId, x, y, z }: TileRequest,
    bytes: Uint8Array,
    source: VectorSourceSpecification,
    fetcher: RasterTileProvider,
  ): Promise<RasterTileData | null> {
    const encoding = (source.encoding ?? fetcher.encoding) as DemEncoding | undefined
    const { hooks } = this.style

    try {
      return await decodeRasterTile(
        bytes,
        { ...(source as DemSourceSpecification), type: source.type, ...(encoding !== undefined ? { encoding } : {}) },
        { decodeImage: hooks.decodeRasterImage ?? decodeRasterImageInBrowser, decodePixels: hooks.decodeImage ?? decodeImageInBrowser },
      )
    } catch (error) {
      // A server answering an error page with status 200: draw the other layers without this tile, as MapLibre does.
      if (this.rawTiles.firstUndecodableTile(sourceId)) {
        console.warn(
          `MapStyleSource: a tile of source "${sourceId}" (${z}/${x}/${y}) is not an image and is skipped; check that its server answers PNG, JPEG, WebP or AVIF. ${(error as Error).message}`,
        )
      }

      return null
    }
  }

  /**
   * The labels of a tile that face the viewer (`screenSymbols`): point-placed text, laid out once around its
   * anchor. Collision is left to the main thread, which sees every tile on the screen.
   */
  protected async processSymbolTile(tile: VectorTileLike, request: TileRequest, empty: TileBucket, signal?: AbortSignal): Promise<TileBucket> {
    const { symbols, rebuildKeys } = collectScreenSymbols(this.style, tile, request)

    if (symbols.length === 0) return empty

    await loadCandidateGlyphs(this.style.glyphs, symbols)
    signal?.throwIfAborted()
    const images = { used: new Set<string>(), missing: new Set<string>() }
    const options = { zoom: request.zoom, tileUnitsPerPixel: tileUnitsPerPixel(request.zoom, request.z), styleImages: this.style.images, images }
    const layout = new ScreenSymbolLayout((fontStack, codePoint) => this.style.glyphs.get(fontStack, codePoint), options)

    for (const symbol of symbols) layout.add(symbol)

    const mesh = layout.build()

    return {
      ...empty,
      symbols: mesh,
      images: [...images.used],
      missingImages: [...images.missing],
      rebuildFeatureKeys: [...rebuildKeys],
      byteLength: symbolMeshByteLength(mesh),
    }
  }

  /**
   * The features drawn under a point or polygon, top-most first: labels (they draw above every shape), then
   * shapes from the top style layer down, as MapLibre orders them. Features with an id are listed once per layer
   * even when several tiles hold them.
   */
  async queryRenderedFeatures(query: RenderedFeatureQuery, attempt = 1): Promise<RenderedSourceFeature[]> {
    const layers = this.style.layers
    const hits = await this.queries.collectRenderedHits(query, layers)

    // The style changed while tiles loaded: the answer would mix two styles. Ask again, once or twice.
    if (this.style.layers !== layers && attempt < 3) return this.queryRenderedFeatures(query, attempt + 1)

    return sortQueryHits(hits)
  }

  /**
   * Every feature of a source in the given tiles (MapLibre's `querySourceFeatures`), whether drawn or not, in tile
   * order. A feature crossing tiles is listed once per tile, clipped to each, as in MapLibre.
   */
  querySourceFeatures(query: SourceFeatureQuery): Promise<SourceFeature[]> {
    return this.queries.querySourceFeatures(query)
  }

  /**
   * Forgets raw tiles overlapping the rectangles (`null`: every tile), so the next request fetches them again.
   * Requests already waiting on a forgotten tile still get it.
   */
  invalidate(rectangles: readonly MercatorRectangle[] | null): void {
    this.rawTiles.invalidate(rectangles)
  }

  /**
   * `fetch`, through the main thread when it asked to see requests (`transformRequest`) or for a URL scheme only a
   * protocol added there can load. The main thread answers where to fetch, or the bytes.
   */
  protected async resolveAndFetch(url: string, init: RequestInit, kind: Parameters<ResourceFetch>[2]): Promise<Response> {
    const resolve = this.style.hooks.resolveResource
    const custom = !/^(https?|data|blob):/i.test(url)

    if (resolve === undefined || (this.style.options.transformsRequests !== true && !custom)) return this.networkFetch(url, init)

    const answer = await resolve({ url, kind, headers: headersToRecord(init.headers) }, init.signal ?? undefined)

    if ('data' in answer) return answer.data === null ? new Response(null, { status: 404 }) : new Response(answer.data as BlobPart, { status: 200 })

    return this.networkFetch(answer.url, { ...init, headers: answer.headers })
  }
}
