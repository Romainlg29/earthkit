import { createGeoJsonTileProvider } from './geoJsonSource.js'
import type { ProcessorState } from './processorState.js'
import { requiredSourceType } from '../raster/rasterLayers.js'
import { createRasterTileProvider, createVectorTileProvider, type TileSourceSpecification, type VectorTileProviderFactory } from './tileProviders.js'
import type { ResourceFetch } from './tileSources.js'

/**
 * The style source types drawn, and how their tiles are made: a new source type only adds a provider here. Sources
 * of other types (raster…) are skipped with their layers.
 */
const TILE_PROVIDER_FACTORIES: ReadonlyMap<string, VectorTileProviderFactory> = new Map([
  ['vector', createVectorTileProvider],
  ['geojson', createGeoJsonTileProvider],
  ['raster', createRasterTileProvider],
  ['raster-dem', createRasterTileProvider],
])

/** Loads the tile providers of a style's sources (`ProcessorState.fetchers`), once each, and says which sources the layers read. */
export class StyleSources {
  protected readonly state: ProcessorState
  protected readonly fetchResource: ResourceFetch
  /** Sources that failed to load, by their specification: retried only when replaced (`addSource`, a reload). */
  protected readonly failedSources = new WeakSet<TileSourceSpecification>()
  /** Sources whose TileJSON or PMTiles header is loading. */
  protected readonly pendingSources = new Map<string, { source: TileSourceSpecification; load: Promise<void> }>()

  constructor(state: ProcessorState, fetchResource: ResourceFetch) {
    this.state = state
    this.fetchResource = fetchResource
  }

  /** The load of a source in progress, if any. */
  pending(id: string): Promise<void> | undefined {
    return this.pendingSources.get(id)?.load
  }

  /** Sources at least one drawn layer reads. */
  usedSources(): Set<string> {
    return new Set(
      this.state.layers.flatMap(layer =>
        layer.type !== 'background' && layer.source !== undefined && this.readsRightSourceType(layer.type, layer.source) ? [layer.source] : [],
      ),
    )
  }

  /**
   * Whether a layer of this type can read this source: a source type without a provider (image, video…), a fill on a
   * raster source or a hillshade on a vector one draws nothing, is listed as skipped and does not load the source.
   */
  readsRightSourceType(layerType: string, sourceId: string): boolean {
    const source = this.state.document.sources[sourceId] as { type?: string } | undefined

    if (source === undefined) return true

    if (source.type === undefined || !TILE_PROVIDER_FACTORIES.has(source.type)) return false

    const required = this.state.layerTypes.has(layerType) ? 'vector' : requiredSourceType(layerType)

    // Vector and GeoJSON sources both give features; raster layers need their own source type.
    return required === 'vector' ? source.type !== 'raster' && source.type !== 'raster-dem' : source.type === required
  }

  /** Loads a source's fetcher once: a second style change while it loads waits for the same load. */
  load(id: string, errors: string[]): Promise<void> {
    const source = this.state.document.sources[id] as TileSourceSpecification | undefined

    if (source === undefined || !TILE_PROVIDER_FACTORIES.has(source.type) || this.state.fetchers.has(id) || this.failedSources.has(source)) {
      return Promise.resolve()
    }

    const pending = this.pendingSources.get(id)

    if (pending?.source === source) return pending.load

    const load = this.fetchSource(id, source, errors).finally(() => {
      if (this.pendingSources.get(id)?.load === load) this.pendingSources.delete(id)
    })

    this.pendingSources.set(id, { source, load })

    return load
  }

  protected async fetchSource(id: string, source: TileSourceSpecification, errors: string[]): Promise<void> {
    const { document, options, fetchers } = this.state

    try {
      const create = TILE_PROVIDER_FACTORIES.get(source.type)!
      const fetcher = await create(source, { baseUrl: options.baseUrl, requestHeaders: options.requestHeaders, fetch: this.fetchResource }, id)

      if (document.sources[id] === source) fetchers.set(id, fetcher) // not removed or replaced meanwhile
    } catch (error) {
      this.failedSources.add(source)
      const message = `MapStyleSource: source "${id}" is unavailable, its layers are skipped. ${(error as Error).message}`

      console.warn(message)
      errors.push(message)
    }
  }
}
