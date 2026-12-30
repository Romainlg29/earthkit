import type { FeatureFilter } from '@maplibre/maplibre-gl-style-spec'
import type { Feature, GeoJSON } from 'geojson'
import GeoJSONVT, { type LegacyFeature } from 'geojson-vt'
import Supercluster from 'supercluster'

import { shapeTableOf, toGeoJsonData } from '../shapes/sourceData.js'
import type { ShapeTable } from '../ShapeTable.js'
import {
  applyGeoJsonDiff,
  boundsRectangles,
  featureRectangles,
  geoJsonFeatureId,
  toFeatures,
  type GeoJsonFeatureId,
  type GeoJsonSourceDiff,
} from './geoJsonData.js'
import {
  boxOf,
  clusterablePoints,
  compileClusterProperties,
  compileFilter,
  GEOJSON_LAYER,
  GeoJsonTile,
  resolveOptions,
  UNITS_PER_PIXEL,
  type GeoJsonSourceSpecification,
  type ResolvedOptions,
  type TileEntry,
} from './geoJsonTiles.js'
import type { MercatorRectangle } from './rectangles.js'
import { TableClusters, type ClusterSettings } from './table/tableClusters.js'
import type { TableRowsOptions } from './table/tableRows.js'
import { TableSource } from './table/tableSource.js'
import type { VectorTileLike, VectorTileProvider, VectorTileProviderFactory } from './tileProviders.js'
import { resolveUrl, type FetcherContext } from './tileSources.js'
import { TILE_EXTENT, TILE_SIZE_PIXELS, type GeoJsonSourceQuery } from './types.js'

export { GEOJSON_LAYER, type GeoJsonSourceSpecification } from './geoJsonTiles.js'

/** A change of a GeoJSON source's data: where its tiles changed. */
export interface GeoJsonDataChange {
  /** Areas whose tiles must be processed again; null for everywhere. */
  rectangles: MercatorRectangle[] | null
  /** How far beyond a tile its data reaches (the tile buffer), in tiles: widens `rectangles` per zoom. */
  marginTiles: number
}

/** The tile index of one data set: geojson-vt for shapes, supercluster for clustered points. */
interface TileIndex {
  getTile(z: number, x: number, y: number): { features: LegacyFeature[] } | null
}

/** A geojson-vt cut of some features: its tile index, and the features in the order it numbered them (`generateId`). */
interface FeatureCut {
  index: TileIndex
  drawn: readonly Feature[]
}

/**
 * `updateData` cuts only the changed features, in a second index over the first; past this share of the data (and
 * `MINIMUM_REBUILD_FEATURES`), the whole data is cut again and the second index starts empty.
 */
const OVERLAY_REBUILD_SHARE = 1 / 8
const MINIMUM_REBUILD_FEATURES = 256

/**
 * A GeoJSON style source in the vector tile worker. Tiles the data with geojson-vt (and clusters points with
 * supercluster when `cluster` is on), as MapLibre does, and hands the style processor tiles shaped like decoded
 * vector tiles, with one layer.
 *
 * `setData` and `updateData` replace the data (an object, or a URL fetched through the style's request
 * rewriting) and answer the areas whose tiles changed, so only those regions are redrawn.
 */
export class GeoJsonTileSource implements VectorTileProvider {
  attribution?: string
  readonly minimumZoom = 0
  readonly maximumZoom: number
  readonly singleLayer = GEOJSON_LAYER
  /** Settles once every `setData` and `updateData` call so far has applied (or failed). */
  ready: Promise<void> = Promise.resolve()
  protected readonly options: ResolvedOptions
  /**
   * Data given as a `ShapeTable`, cut or clustered from its arrays (`features` and the indexes below stay empty then).
   * `updateData` rebuilds it into features and takes the paths below.
   */
  protected table: TableSource | TableClusters | null = null
  /** Every feature of the data, before the source `filter`. */
  protected features: Feature[] = []
  /** Clustered points: supercluster over every point, made again on each change (points cluster fast). */
  protected clusters: Supercluster | null = null
  /** Shapes: the cut of the whole data at the last `setData` (or rebuild). */
  protected base: FeatureCut | null = null
  /** Features added or changed by `updateData` since, by id: cut on their own (`overlayCut`), drawn over the base. */
  protected readonly overlay = new Map<GeoJsonFeatureId, Feature>()
  protected overlayCut: FeatureCut | null = null
  /** Ids whose version in the base is out of date (changed or removed since): the base's tiles leave them out. */
  protected readonly superseded = new Set<GeoJsonFeatureId>()
  /**
   * With `generateId`, the tile id of each feature that entered the overlay: its index in the base when it was there
   * (whose version is left out, so the index is free), else a number after the base's. Stable until everything is cut
   * again, so feature-state set on an edited feature stays.
   */
  protected readonly overlayTileIds = new Map<GeoJsonFeatureId, number>()
  /** The next tile id `overlayTileIds` gives a feature new to the base. */
  protected nextOverlayTileId = 0
  /** With `generateId`, each base feature's index, by id: made when first needed. */
  protected baseIndexes: Map<GeoJsonFeatureId, number> | null = null
  protected readonly filter: FeatureFilter | null
  /** Ids of the features left out of the tiles (`hiddenFeatureIds`), still in the data. */
  protected hidden: ReadonlySet<GeoJsonFeatureId>
  /** With clusters, the ids tiles carry for the hidden points: their own, or with `generateId` their index among the points. */
  protected hiddenTileIds: ReadonlySet<unknown> = new Set()

  protected constructor(
    protected readonly sourceId: string,
    source: GeoJsonSourceSpecification,
    protected readonly context: FetcherContext,
  ) {
    this.options = resolveOptions(source)
    this.maximumZoom = this.options.maximumZoom
    if (typeof source.attribution === 'string') this.attribution = source.attribution

    this.filter = source.filter === undefined ? null : compileFilter(source.filter, sourceId)
    this.hidden = new Set(source.hiddenFeatureIds ?? [])
    this.hiddenTileIds = this.hidden
    if (this.options.cluster && this.options.clusterProperties !== undefined) compileClusterProperties(this.options.clusterProperties, sourceId) // throws early
  }

  /** Loads the source's `data` (fetching a URL); throws an error that states the fix when it cannot. */
  static async create(sourceId: string, source: GeoJsonSourceSpecification, context: FetcherContext): Promise<GeoJsonTileSource> {
    const tileSource = new GeoJsonTileSource(sourceId, source, context)

    await tileSource.setData(source.data ?? { type: 'FeatureCollection', features: [] })

    return tileSource
  }

  /**
   * How far a tile's data reaches past its edges, in tiles: the buffer, or for clusters the cluster radius
   * (supercluster pads each tile by it, whatever the buffer).
   */
  get marginTiles(): number {
    const { bufferPixels, cluster, clusterRadiusPixels } = this.options

    return (cluster ? Math.max(bufferPixels, clusterRadiusPixels) : bufferPixels) / TILE_SIZE_PIXELS
  }

  /**
   * Replaces the data: GeoJSON, or a URL answering GeoJSON (relative to the style). Answers where tiles changed:
   * where the old and the new data lie. A URL that fails keeps the previous data and rejects. Calls apply in order.
   */
  setData(data: GeoJSON | string | ShapeTable): Promise<GeoJsonDataChange> {
    return this.enqueue(async () => {
      const loaded = typeof data === 'string' ? await this.fetchData(data) : data
      const before = this.dataRectangles()
      const table = shapeTableOf(loaded)

      if (table === null) this.buildIndex(toFeatures(loaded as GeoJSON))
      else this.useTable(table)

      // The old and the new data, one box each: clusters never leave the box of their points.
      return { rectangles: [...before, ...this.dataRectangles()], marginTiles: this.marginTiles }
    })
  }

  /** One box (two across the antimeridian) around the data as it is drawn. */
  protected dataRectangles(): MercatorRectangle[] {
    if (this.table === null) return boxOf(this.drawnFeatures(this.features))

    const { bounds } = this.table

    return bounds === null ? [] : boundsRectangles(bounds)
  }

  protected useTable(table: ShapeTable): void {
    const { promoteId, generateId } = this.options
    const rows: TableRowsOptions = { layerName: GEOJSON_LAYER, promoteId, generateId, filter: this.filter, filterExpression: this.options.filter }
    // Built before anything is forgotten: data that cannot be read changes nothing
    const index = this.options.cluster ? new TableClusters(table, { ...rows, ...this.clusterSettings() }) : this.cutTable(table, rows)

    this.reset([])
    this.table = index
  }

  protected cutTable(table: ShapeTable, rows: TableRowsOptions): TableSource {
    const { bufferPixels, tolerancePixels, maximumZoom, lineMetrics } = this.options

    return new TableSource(table, {
      ...rows,
      extent: TILE_EXTENT,
      buffer: bufferPixels * UNITS_PER_PIXEL,
      tolerance: tolerancePixels * UNITS_PER_PIXEL,
      maximumZoom,
      lineMetrics,
    })
  }

  /**
   * Applies a diff (`updateData`). Answers where tiles changed: around the changed features, or where the old and
   * new data lie when points are clustered (a cluster moves with any of its points).
   */
  updateData(diff: GeoJsonSourceDiff): Promise<GeoJsonDataChange> {
    return this.enqueue(() => Promise.resolve(this.applyDiff(diff)))
  }

  protected applyDiff(diff: GeoJsonSourceDiff): GeoJsonDataChange {
    // Edits work on features: a table is rebuilt into them once, then edited like any data.
    if (this.table !== null) this.buildIndex(toFeatures(toGeoJsonData(this.table.table)))

    if (this.options.cluster) {
      const before = this.drawnFeatures(this.features)

      this.buildIndex(applyGeoJsonDiff(this.features, diff, this.options.promoteId, this.sourceId).features)

      return { rectangles: [...boxOf(before), ...boxOf(this.drawnFeatures(this.features))], marginTiles: this.marginTiles }
    }

    const applied = applyGeoJsonDiff(this.features, diff, this.options.promoteId, this.sourceId)

    this.features = applied.features
    const rebuilt = this.applyToOverlay(applied.before, applied.after, diff.removeAll === true)

    if (rebuilt !== false) return { rectangles: rebuilt, marginTiles: this.marginTiles }

    return { rectangles: featureRectangles([...this.drawnFeatures(applied.before), ...this.drawnFeatures(applied.after)]), marginTiles: this.marginTiles }
  }

  /**
   * Cuts the changed features on their own, over the base, whose versions of them are left out from now on: an edit
   * costs the size of the edits so far, not of the data. Past a share of the data, everything is cut again: then
   * answers where tiles changed (around every feature changed since the last full cut, or everywhere with
   * `generateId`, whose ids all move), else false.
   */
  protected applyToOverlay(before: readonly Feature[], after: readonly Feature[], removedAll: boolean): MercatorRectangle[] | null | false {
    this.supersede(before, after)

    const baseSize = this.base?.drawn.length ?? 0

    // Removed features count too: their versions still weigh on the base until it is cut again.
    if (removedAll || this.superseded.size > Math.max(MINIMUM_REBUILD_FEATURES, baseSize * OVERLAY_REBUILD_SHARE)) {
      const changed =
        this.options.generateId || removedAll ? null : [...this.overlay.values(), ...(this.base?.drawn ?? []).filter(feature => this.isSuperseded(feature))]

      this.buildIndex(this.features)

      return changed === null ? null : featureRectangles(changed)
    }

    const drawn = this.drawnFeatures([...this.overlay.values()])

    this.overlayCut = drawn.length === 0 ? null : { index: this.cut(drawn), drawn }

    return false
  }

  /** Marks the changed features' base versions out of date, and puts their new versions in the overlay. */
  protected supersede(before: readonly Feature[], after: readonly Feature[]): void {
    const promoteId = this.options.promoteId

    // Changes before additions: a replaced feature is removed, then added back as it is now.
    for (const feature of before) {
      const id = geoJsonFeatureId(feature, promoteId)

      if (id === undefined) continue

      this.superseded.add(id)
      this.overlay.delete(id)
    }

    for (const feature of after) {
      const id = geoJsonFeatureId(feature, promoteId)

      if (id === undefined) continue

      this.superseded.add(id)
      this.overlay.set(id, feature)
      if (this.options.generateId && !this.overlayTileIds.has(id)) this.overlayTileIds.set(id, this.baseIndexOf(id) ?? this.nextOverlayTileId++)
    }
  }

  protected isSuperseded(feature: Feature): boolean {
    const id = geoJsonFeatureId(feature, this.options.promoteId)

    return id !== undefined && this.superseded.has(id)
  }

  /** With `generateId`, a feature's index in the base, or undefined when the base does not hold it. */
  protected baseIndexOf(id: GeoJsonFeatureId): number | undefined {
    if (this.baseIndexes === null) {
      const promoteId = this.options.promoteId

      this.baseIndexes = new Map()
      for (const [index, feature] of (this.base?.drawn ?? []).entries()) {
        const featureId = geoJsonFeatureId(feature, promoteId)

        if (featureId !== undefined && !this.baseIndexes.has(featureId)) this.baseIndexes.set(featureId, index)
      }
    }

    return this.baseIndexes.get(id)
  }

  /**
   * Leaves the features of these ids out of the tiles (replacing the previous ids), keeping them in the data: no
   * tiling again, only the tiles around the features that appear or disappear are processed again (around the whole
   * data when points are clustered; hidden points still count in their clusters, and clusters are never hidden). Applies in order with data changes.
   */
  setHiddenFeatures(ids: readonly GeoJsonFeatureId[]): Promise<GeoJsonDataChange> {
    return this.enqueue(() => Promise.resolve(this.applyHiddenFeatures(ids)))
  }

  protected applyHiddenFeatures(ids: readonly GeoJsonFeatureId[]): GeoJsonDataChange {
    const next = new Set(ids)
    const changed = new Set<GeoJsonFeatureId>()

    for (const id of next) if (!this.hidden.has(id)) changed.add(id)

    for (const id of this.hidden) if (!next.has(id)) changed.add(id)

    const previous = this.hidden

    this.hidden = next
    this.hiddenTileIds = this.tileIdsOf(next)
    if (changed.size === 0) return { rectangles: [], marginTiles: this.marginTiles }

    if (this.options.cluster) return { rectangles: this.dataRectangles(), marginTiles: this.marginTiles }

    if (this.table !== null) return { rectangles: featureRectangles(this.table.featuresToggled(previous, next)), marginTiles: this.marginTiles }

    const promoteId = this.options.promoteId
    const touched = this.features.filter(feature => {
      const id = geoJsonFeatureId(feature, promoteId)

      return id !== undefined && changed.has(id)
    })

    return { rectangles: featureRectangles(this.drawnFeatures(touched)), marginTiles: this.marginTiles }
  }

  /** Runs data changes one after the other, in the order called. */
  protected enqueue<Result>(task: () => Promise<Result>): Promise<Result> {
    const run = this.ready.then(task)

    this.ready = run.then(
      () => {},
      () => {},
    )

    return run
  }

  async loadTile(x: number, y: number, z: number): Promise<VectorTileLike | null> {
    await this.ready

    if (this.table !== null) return this.table.tile(z, x, y, this.hidden)

    const entries: TileEntry[] = []

    if (this.clusters !== null) this.collectClusterEntries(this.clusters.getTile(z, x, y)?.features ?? [], entries)
    else this.collectShapeEntries(z, x, y, entries)

    return entries.length === 0 ? null : new GeoJsonTile(entries)
  }

  protected collectClusterEntries(features: readonly unknown[], entries: TileEntry[]): void {
    for (const feature of features) {
      if (this.hiddenTileIds.size === 0 || !this.isHiddenPoint(feature as LegacyFeature)) {
        entries.push({ feature: feature as LegacyFeature, id: (feature as LegacyFeature).id })
      }
    }
  }

  /** The base without its out-of-date and hidden features, then the changed features over it. */
  protected collectShapeEntries(z: number, x: number, y: number, entries: TileEntry[]): void {
    const base = this.base
    const overlay = this.overlayCut

    for (const feature of base?.index.getTile(z, x, y)?.features ?? []) {
      const id = this.originalId(feature, base!)

      if (id === undefined || (!this.superseded.has(id) && !this.hidden.has(id))) entries.push({ feature, id: feature.id })
    }

    for (const feature of overlay?.index.getTile(z, x, y)?.features ?? []) {
      const id = this.originalId(feature, overlay!)

      if (id !== undefined && this.hidden.has(id)) continue

      // Generated ids stay as they were in the base, or follow on from the base's for new features: distinct and stable.
      entries.push({ feature, id: this.options.generateId ? this.overlayTileIds.get(id!) : feature.id })
    }
  }

  /** The id of a cut's tile feature in the data: its `id` or `promoteId` property, or with `generateId` its feature's. */
  protected originalId(feature: LegacyFeature, cut: FeatureCut): GeoJsonFeatureId | undefined {
    const promoteId = this.options.promoteId

    if (this.options.generateId) {
      const source = cut.drawn[feature.id as number]

      return source === undefined ? undefined : geoJsonFeatureId(source, promoteId)
    }

    const id = promoteId === undefined ? feature.id : (feature.tags as Record<string, unknown> | null)?.[promoteId]

    return typeof id === 'string' || typeof id === 'number' ? id : undefined
  }

  /** Whether a clustered tile feature is a hidden point (`hiddenFeatureIds`). Clusters never are. */
  protected isHiddenPoint(feature: LegacyFeature): boolean {
    // A cluster's id is supercluster's own number, which may equal a hidden point's id.
    if ((feature.tags as Record<string, unknown> | null)?.['cluster'] === true) return false

    const promoteId = this.options.promoteId
    const id = promoteId === undefined || this.options.generateId ? feature.id : (feature.tags as Record<string, unknown> | null)?.[promoteId]

    return id !== undefined && id !== null && this.hiddenTileIds.has(id)
  }

  /**
   * With clusters, the ids tiles carry for points of these ids: the same, or with `generateId` their index among the
   * clustered points (a MultiPoint's points each).
   */
  protected tileIdsOf(ids: ReadonlySet<GeoJsonFeatureId>): ReadonlySet<unknown> {
    if (ids.size === 0 || !this.options.generateId || !this.options.cluster) return ids

    const promoteId = this.options.promoteId
    const indexes = new Set<number>()
    let index = 0

    for (const feature of this.drawnFeatures(this.features)) {
      const count = clusterablePoints(feature).length
      const id = geoJsonFeatureId(feature, promoteId)

      if (id !== undefined && ids.has(id)) for (let each = 0; each < count; each++) indexes.add(index + each)

      index += count
    }

    return indexes
  }

  /** Answers a cluster query (`getClusterExpansionZoom`, `getClusterChildren`, `getClusterLeaves`). */
  async query(query: GeoJsonSourceQuery): Promise<unknown> {
    await this.ready
    const clusters = this.table instanceof TableClusters ? this.table : this.clusters

    if (clusters === null) {
      throw new Error(`GeoJsonSource: source "${this.sourceId}" does not cluster its points; set \`cluster: true\` on it to query clusters.`)
    }

    try {
      switch (query.kind) {
        case 'clusterExpansionZoom':
          return clusters.getClusterExpansionZoom(query.clusterId)
        case 'clusterChildren':
          return clusters.getChildren(query.clusterId)
        case 'clusterLeaves':
          return clusters.getLeaves(query.clusterId, query.limit, query.offset)
      }
    } catch (error) {
      throw new Error(
        `GeoJsonSource: source "${this.sourceId}" has no cluster ${query.clusterId} (${(error as Error).message}); use a \`cluster_id\` of a feature drawn now.`,
        { cause: error },
      )
    }
  }

  protected async fetchData(url: string): Promise<GeoJSON> {
    const absolute = resolveUrl(url, this.context.baseUrl)
    const response = await this.context.fetch(absolute, { headers: this.context.requestHeaders }, 'Source')

    if (!response.ok) throw new Error(`GeoJsonSource: ${absolute} answered ${response.status}.`)

    return (await response.json()) as GeoJSON
  }

  /** The features the source `filter` keeps (all of them without one). */
  protected drawnFeatures(features: readonly Feature[]): Feature[] {
    const filter = this.filter

    if (filter === null) return [...features]

    return features.filter(feature => {
      const id = feature.id
      const styleFeature = { type: feature.geometry?.type ?? 'Unknown', properties: feature.properties ?? {}, ...(id !== undefined ? { id } : {}) }

      return filter.filter({ zoom: 0 }, styleFeature as never)
    })
  }

  /** Forgets every index and edit; the data is these features from now on. */
  protected reset(features: Feature[]): void {
    this.features = features
    this.table = null
    this.clusters = null
    this.base = null
    this.overlay.clear()
    this.overlayCut = null
    this.superseded.clear()
    this.overlayTileIds.clear()
    this.baseIndexes = null
  }

  /** Keeps every feature and tiles those the filter keeps, all over again. Data that cannot be tiled changes nothing. */
  protected buildIndex(features: Feature[]): void {
    const drawn = this.drawnFeatures(features)
    const { cluster, generateId } = this.options
    const clusters = cluster ? this.clusterIndex(drawn) : null
    const base = cluster ? null : { index: this.cut(drawn), drawn }

    // Both indexes are built, so nothing below can fail and leave the source without data
    this.reset(features)

    // With `generateId`, a point's tile id is its index, which the new data may change.
    if (cluster && generateId) this.hiddenTileIds = this.tileIdsOf(this.hidden)

    this.clusters = clusters
    this.base = base

    if (base !== null) this.nextOverlayTileId = drawn.length
  }

  protected clusterIndex(drawn: readonly Feature[]): Supercluster {
    const points = drawn.flatMap(feature => clusterablePoints(feature))
    const { supercluster, map } = this.clusterSettings()

    return new Supercluster({ ...supercluster, ...(map === undefined ? {} : { map }) } as never).load(points as never)
  }

  /** Supercluster's options from the source's, shared by features and tables. */
  protected clusterSettings(): ClusterSettings {
    const options = this.options
    const properties = options.clusterProperties === undefined ? undefined : compileClusterProperties(options.clusterProperties, this.sourceId)

    return {
      supercluster: {
        minZoom: 0,
        maxZoom: Math.max(options.clusterMaximumZoom, 0),
        minPoints: options.clusterMinimumPoints,
        radius: options.clusterRadiusPixels * UNITS_PER_PIXEL,
        extent: TILE_EXTENT,
        generateId: options.generateId,
        ...(properties === undefined ? {} : { reduce: properties.reduce }),
      },
      map: properties?.map,
      mapExpressions: Object.values(options.clusterProperties ?? {}).map(([, map]) => map),
    }
  }

  /** A geojson-vt index over features, with the source's options. */
  protected cut(drawn: Feature[]): TileIndex {
    const options = this.options

    return new GeoJSONVT(
      { type: 'FeatureCollection', features: drawn },
      {
        maxZoom: options.maximumZoom,
        buffer: options.bufferPixels * UNITS_PER_PIXEL,
        tolerance: options.tolerancePixels * UNITS_PER_PIXEL,
        extent: TILE_EXTENT,
        lineMetrics: options.lineMetrics,
        generateId: options.generateId,
      },
    ) as TileIndex
  }
}

/** Creates the provider of a `geojson` style source. */
export const createGeoJsonTileProvider: VectorTileProviderFactory = (source, context, sourceId) =>
  GeoJsonTileSource.create(sourceId, source as GeoJsonSourceSpecification, context)
