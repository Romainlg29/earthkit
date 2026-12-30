import { EditedTable } from '../shapes/editedTable.js'
import { isPosted } from '../shapes/sourceData.js'
import { ShapeTable } from '../ShapeTable.js'
import { createGeoJsonTileProvider, GeoJsonTileSource } from './geoJsonSource.js'
import type { StyleDocument } from './styleDocument.js'
import type { StyleState } from './styleState.js'
import { requiredSourceType } from '../raster/rasterLayers.js'
import { createRasterTileProvider, createVectorTileProvider, type TileSourceSpecification, type VectorTileProviderFactory } from './tileProviders.js'
import type { ResourceFetch } from './tileSources.js'

/** Whether a source's `data` is GeoJSON objects: not a URL, nor a table in any form. */
const isObjects = (data: unknown): boolean => typeof data === 'object' && data !== null && !(data instanceof ShapeTable) && !isPosted(data)

/**
 * Once a source has made its own table, from GeoJSON objects or by folding an edited one, its document takes that table
 * (with the changes since) in place of what it was made from, so the worker does not keep both.
 */
export const adoptTable = (document: StyleDocument, sourceId: string, provider: GeoJsonTileSource): void => {
  const source = document.sources[sourceId] as { data?: unknown } | undefined
  const data = source?.data

  if (!isObjects(data)) return

  const table = provider.wholeTable ?? (data instanceof EditedTable ? provider.editsSince(data.table) : null)

  if (table !== null) document.sources[sourceId] = { ...source, data: table } as never
}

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

/** Loads the tile providers of a style's sources (`StyleState.fetchers`), once each, and says which sources the layers read. */
export class StyleSources {
  protected readonly style: StyleState
  protected readonly fetchResource: ResourceFetch
  /** Sources that failed to load, by their specification: retried only when replaced (`addSource`, a reload). */
  protected readonly failedSources = new WeakSet<TileSourceSpecification>()
  /** Sources whose TileJSON or PMTiles header is loading. */
  protected readonly pendingSources = new Map<string, { source: TileSourceSpecification; load: Promise<void> }>()

  constructor(style: StyleState, fetchResource: ResourceFetch) {
    this.style = style
    this.fetchResource = fetchResource
  }

  /** The load of a source in progress, if any. */
  pending(id: string): Promise<void> | undefined {
    return this.pendingSources.get(id)?.load
  }

  /** Sources at least one drawn layer reads. */
  usedSources(): Set<string> {
    return new Set(
      this.style.layers.flatMap(layer =>
        layer.type !== 'background' && layer.source !== undefined && this.readsRightSourceType(layer.type, layer.source) ? [layer.source] : [],
      ),
    )
  }

  /**
   * Whether a layer of this type can read this source: a source type without a provider (image, video…), a fill on a
   * raster source or a hillshade on a vector one draws nothing, is listed as skipped and does not load the source.
   */
  readsRightSourceType(layerType: string, sourceId: string): boolean {
    const source = this.style.document.sources[sourceId] as { type?: string } | undefined

    if (source === undefined) return true

    if (source.type === undefined || !TILE_PROVIDER_FACTORIES.has(source.type)) return false

    const required = this.style.layerTypes.has(layerType) ? 'vector' : requiredSourceType(layerType)

    // Vector and GeoJSON sources both give features; raster layers need their own source type.
    return required === 'vector' ? source.type !== 'raster' && source.type !== 'raster-dem' : source.type === required
  }

  /** Loads a source's fetcher once: a second style change while it loads waits for the same load. */
  load(id: string, errors: string[]): Promise<void> {
    const source = this.style.document.sources[id] as TileSourceSpecification | undefined

    if (source === undefined || !TILE_PROVIDER_FACTORIES.has(source.type) || this.style.fetchers.has(id) || this.failedSources.has(source)) {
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
    const { document, options, fetchers } = this.style

    try {
      const create = TILE_PROVIDER_FACTORIES.get(source.type)!
      const fetcher = await create(source, { baseUrl: options.baseUrl, requestHeaders: options.requestHeaders, fetch: this.fetchResource }, id)

      if (document.sources[id] !== source) return // removed or replaced meanwhile

      fetchers.set(id, fetcher)
      if (fetcher instanceof GeoJsonTileSource) adoptTable(document, id, fetcher)
    } catch (error) {
      this.failedSources.add(source)
      const message = `MapStyleSource: source "${id}" is unavailable, its layers are skipped. ${(error as Error).message}`

      console.warn(message)
      errors.push(message)
    }
  }
}
