import { featureFilter, type FeatureFilter } from '@maplibre/maplibre-gl-style-spec'

import type { PlacedLabel } from './drapedLabels.js'
import {
  clipQueryToTile,
  featureHitTesters,
  getTileFeatureIndex,
  MAXIMUM_QUERY_RADIUS_PIXELS,
  polygonIntersectsBoxes,
  queryBounds,
  type QueryGeometry,
} from './featureIndex.js'
import { shapeTranslatePixels } from './layerProperties.js'
import type { StyleState } from './styleState.js'
import type { RawTileCache } from './rawTileCache.js'
import type { Point } from './ShapeBuilder.js'
import type { CompiledStyleLayer, StyleFeature } from './styleLayers.js'
import { scaleGeometry, tileUnitsPerPixel } from './tileGeometry.js'
import type { VectorTileLike } from './tileProviders.js'
import {
  TILE_EXTENT,
  type QueryTile,
  type RenderedFeatureQuery,
  type RenderedSourceFeature,
  type SourceFeature,
  type SourceFeatureQuery,
  type TileRequest,
} from './types.js'

/** Tiles whose placed label boxes are kept for `queryRenderedFeatures`; others are laid out again when queried. */
const PLACED_LABEL_CACHE_SIZE = 256
/** Features `querySourceFeatures` returns at most, so a careless query cannot flood the main thread. */
const MAXIMUM_SOURCE_FEATURES = 100_000

/** The labels a tile placed, with what they were placed from: they are stale once the tile or the layers change. */
export interface TileLabels {
  /** The decoded tile's serial (`tileSerial`): a refetched tile gets another. Not the tile, so the cache keeps no tile alive. */
  tileSerial: number
  layers: readonly CompiledStyleLayer[]
  labels: PlacedLabel[]
}

/** A feature a query hit, with what orders it among the others. */
export interface QueryHit {
  feature: RenderedSourceFeature
  /** Labels draw above every shape layer. */
  label: boolean
  layerIndex: number
  order: number
}

/** Where a hit feature is: its tile, and its place in the tile's layer. */
interface HitPlace {
  tileRequest: QueryTile
  tile: VectorTileLike
  sourceLayer: string
  featureIndex: number
}

/** One tile of a rendered-feature query, with the query in its units. */
interface QueriedTile {
  tileRequest: QueryTile
  tile: VectorTileLike
  /** The query geometry in the tile's units. */
  inTile: QueryGeometry
  unitsPerPixel: number
  toleranceUnits: number
}

/** A shape layer's hit test, with the query moved back by the layer's translate. */
interface LayerHitTest {
  layer: CompiledStyleLayer
  layerName: string
  hitTest: NonNullable<ReturnType<typeof featureHitTesters.get>>
  layerQuery: Point[]
}

const tileSerials = new WeakMap<VectorTileLike, number>()
let nextTileSerial = 1

/** A number naming a decoded tile, without keeping it alive. */
export const tileSerial = (tile: VectorTileLike): number => {
  let serial = tileSerials.get(tile)

  if (serial === undefined) tileSerials.set(tile, (serial = nextTileSerial++))

  return serial
}

/** The same key as `bucketKey` on the main thread. */
export const bucketKeyOf = ({ sourceId, x, y, z, zoom }: TileRequest): string => {
  return `${zoom}/${z}/${x}/${y}/${sourceId}`
}

/** A query's `filter` option, compiled; null without one. Throws, stating the problem, when it does not compile. */
const compileQueryFilter = (filter: unknown): FeatureFilter | null => {
  if (filter === null || filter === undefined) return null

  try {
    return featureFilter(filter as never, 'filter')
  } catch (error) {
    throw new Error(
      `MapStyleSource: the query's \`filter\` is not a valid MapLibre filter expression; check it against the style specification. ${(error as Error).message}`,
      { cause: error },
    )
  }
}

/** Orders hits top-most first: labels, then shapes from the top style layer down, ties in the order found. */
export const sortQueryHits = (hits: QueryHit[]): RenderedSourceFeature[] => {
  hits.sort((first, second) => Number(second.label) - Number(first.label) || second.layerIndex - first.layerIndex || first.order - second.order)

  return hits.map(hit => hit.feature)
}

/** A query's geometry and tolerance in the units of one of its tiles. */
const queryInTile = (query: RenderedFeatureQuery, tileRequest: QueryTile, tile: VectorTileLike): QueriedTile => {
  const { zoom, z, column, y } = tileRequest
  const scale = 2 ** z
  const unitsPerPixel = tileUnitsPerPixel(zoom, z)
  const inTile = query.geometry.map(point => ({ x: (point.x * scale - column) * TILE_EXTENT, y: ((1 - point.y) * scale - y) * TILE_EXTENT }))

  return { tileRequest, tile, inTile, unitsPerPixel, toleranceUnits: query.tolerancePixels * unitsPerPixel }
}

/** The hits of one rendered-feature query, each feature with an id listed once per layer. */
class RenderedHits {
  readonly hits: QueryHit[] = []
  readonly wanted: ReadonlySet<string> | null
  readonly filter: FeatureFilter | null
  protected readonly seen = new Set<string>()
  protected readonly style: StyleState

  constructor(style: StyleState, query: RenderedFeatureQuery) {
    this.style = style
    this.wanted = query.layers === null ? null : new Set(query.layers)
    this.filter = compileQueryFilter(query.filter)
  }

  wants(layerId: string): boolean {
    return this.wanted === null || this.wanted.has(layerId)
  }

  /** Whether a label's feature passes the query's filter: a feature no longer in the tile does not. */
  labelPasses({ tileRequest, tile, sourceLayer, featureIndex }: HitPlace): boolean {
    if (this.filter === null) return true

    const vectorFeature = tile.layers[sourceLayer]?.feature(featureIndex)

    if (vectorFeature === undefined) return false

    const feature: StyleFeature = {
      type: vectorFeature.type,
      properties: vectorFeature.properties,
      id: this.style.featureId(tileRequest.sourceId, sourceLayer, vectorFeature),
    }

    return this.filter.filter({ zoom: tileRequest.zoom }, feature)
  }

  add(layer: CompiledStyleLayer, { tileRequest, tile, sourceLayer, featureIndex }: HitPlace, label: boolean): void {
    const vectorFeature = tile.layers[sourceLayer]?.feature(featureIndex)

    if (vectorFeature === undefined) return

    const id = this.style.featureId(tileRequest.sourceId, sourceLayer, vectorFeature)

    if (id !== undefined) {
      const key = `${layer.id}\u0000${String(id)}`

      if (this.seen.has(key)) return

      this.seen.add(key)
    }

    const feature = this.style.toSourceFeature(tileRequest, sourceLayer, vectorFeature, id) as RenderedSourceFeature

    feature.layer = layer.layerSpecification as RenderedSourceFeature['layer']
    this.hits.push({ feature, label, layerIndex: layer.index, order: this.hits.length })
  }
}

/**
 * Answers `queryRenderedFeatures` and `querySourceFeatures` from the raw tiles, and keeps the label boxes recently
 * processed tiles placed, so a query hits labels as they are drawn.
 */
export class FeatureQueries {
  protected readonly style: StyleState
  protected readonly rawTiles: RawTileCache
  /** Processes a tile again, which remembers its labels (`rememberLabels`). */
  protected readonly processTile: (request: TileRequest) => Promise<unknown>
  /** Labels each recently processed tile placed, by bucket key, most recent last, for `queryRenderedFeatures`. */
  protected readonly placedLabels = new Map<string, TileLabels>()

  constructor(style: StyleState, rawTiles: RawTileCache, processTile: (request: TileRequest) => Promise<unknown>) {
    this.style = style
    this.rawTiles = rawTiles
    this.processTile = processTile
  }

  /** Keeps a tile's placed labels, dropping the least recently processed past `PLACED_LABEL_CACHE_SIZE`. */
  rememberLabels(key: string, labels: TileLabels): void {
    this.placedLabels.delete(key)
    this.placedLabels.set(key, labels)
    if (this.placedLabels.size > PLACED_LABEL_CACHE_SIZE) this.placedLabels.delete(this.placedLabels.keys().next().value!)
  }

  /** The features a rendered-feature query hits in these layers, in the order found (`sortQueryHits` orders them). */
  async collectRenderedHits(query: RenderedFeatureQuery, layers: readonly CompiledStyleLayer[]): Promise<QueryHit[]> {
    const hits = new RenderedHits(this.style, query)

    await this.addScreenLabelHits(hits, query, layers)
    for (const tileRequest of query.tiles) {
      await (tileRequest.buildings === 'only' ? this.addBuildingHits(hits, query, tileRequest, layers) : this.addTileHits(hits, query, tileRequest, layers))
    }

    return hits.hits
  }

  /** Labels facing the viewer, hit on the screen by the main thread: above everything the tiles draw. */
  protected async addScreenLabelHits(hits: RenderedHits, query: RenderedFeatureQuery, layers: readonly CompiledStyleLayer[]): Promise<void> {
    for (const hit of query.screenLabels ?? []) {
      if (!hits.wants(hit.layerId)) continue

      const layer = layers.find(candidate => candidate.id === hit.layerId)
      const tile = layer === undefined ? null : await this.rawTiles.getTile(hit)

      if (layer === undefined || tile === null) continue

      const tileRequest: QueryTile = { sourceId: hit.sourceId, x: hit.x, y: hit.y, z: hit.z, zoom: hit.zoom, column: hit.x, labelsOnly: true }
      const place: HitPlace = { tileRequest, tile, sourceLayer: hit.sourceLayer, featureIndex: hit.featureIndex }

      if (hits.labelPasses(place)) hits.add(layer, place, true)
    }
  }

  /** The buildings a standing tile draws under the query. A tile that can no longer be read answers nothing: the ground still does. */
  protected async addBuildingHits(
    hits: RenderedHits,
    query: RenderedFeatureQuery,
    tileRequest: QueryTile,
    layers: readonly CompiledStyleLayer[],
  ): Promise<void> {
    const buildings = layers.filter(layer => layer.type === 'fill-extrusion' && layer.source === tileRequest.sourceId && hits.wants(layer.id))
    const tile = buildings.length === 0 ? null : await this.rawTiles.getTile(tileRequest).catch(() => null)

    if (tile !== null) this.addShapeLayerHits(hits, queryInTile(query, tileRequest, tile), buildings)
  }

  protected async addTileHits(hits: RenderedHits, query: RenderedFeatureQuery, tileRequest: QueryTile, layers: readonly CompiledStyleLayer[]): Promise<void> {
    const { zoom } = tileRequest
    const labelLayers = new Map(
      layers
        .filter(layer => layer.type === 'symbol' && layer.source === tileRequest.sourceId && layer.isVisibleAtZoom(zoom) && hits.wants(layer.id))
        .map(layer => [layer.id, layer]),
    )

    if (tileRequest.labelsOnly && labelLayers.size === 0) return

    if (!this.style.isVectorSource(tileRequest.sourceId)) return // raster tiles hold no features

    const tile = await this.rawTiles.getTile(tileRequest)

    if (tile === null) return

    const queried = queryInTile(query, tileRequest, tile)

    // Labels: the boxes the tile placed (ring tiles too: their labels reach into the region)
    if (labelLayers.size > 0) await this.addPlacedLabelHits(hits, queried, labelLayers, layers)

    if (tileRequest.labelsOnly) return

    const shapeLayers = tileRequest.buildings === 'none' ? layers.filter(layer => layer.type !== 'fill-extrusion') : layers

    this.addShapeLayerHits(hits, queried, shapeLayers)
  }

  /** The shapes of these layers under the query, from the top layer down: only what the tile draws, inside its square. */
  protected addShapeLayerHits(hits: RenderedHits, queried: QueriedTile, layers: readonly CompiledStyleLayer[]): void {
    const clipped = clipQueryToTile(queried.inTile)

    if (clipped.length === 0) return

    for (let position = layers.length - 1; position >= 0; position--) this.addShapeHits(hits, queried, layers[position]!, clipped)
  }

  protected async addPlacedLabelHits(
    hits: RenderedHits,
    queried: QueriedTile,
    labelLayers: ReadonlyMap<string, CompiledStyleLayer>,
    layers: readonly CompiledStyleLayer[],
  ): Promise<void> {
    const { tileRequest, tile } = queried

    for (const placed of await this.getPlacedLabels(tileRequest, tile, layers)) {
      const layer = labelLayers.get(placed.layerId)

      if (layer === undefined || !polygonIntersectsBoxes(queried.inTile, placed.boxes, queried.toleranceUnits)) continue

      const place: HitPlace = { tileRequest, tile, sourceLayer: placed.sourceLayer, featureIndex: placed.featureIndex }

      if (hits.labelPasses(place)) hits.add(layer, place, true)
    }
  }

  /** The features of one shape layer under the query, clipped to the tile. */
  protected addShapeHits(hits: RenderedHits, queried: QueriedTile, layer: CompiledStyleLayer, clipped: Point[]): void {
    const { tileRequest, tile, unitsPerPixel, toleranceUnits } = queried
    const { sourceId, zoom } = tileRequest
    const hitTest = featureHitTesters.get(layer.type)
    const layerName = this.style.layerNameOf(layer)

    if (hitTest === undefined || layer.custom !== null || layer.source !== sourceId || layerName === undefined) return

    if (!layer.isVisibleAtZoom(zoom) || !hits.wants(layer.id)) return

    const index = getTileFeatureIndex(tile, layerName)

    if (index === null) return

    // A translated layer (`fill-translate`…) is drawn moved: query the features under the query moved back.
    const [rightPixels, downPixels] = shapeTranslatePixels(layer, zoom)
    const layerQuery =
      rightPixels === 0 && downPixels === 0
        ? clipped
        : clipped.map(point => ({ x: point.x - rightPixels * unitsPerPixel, y: point.y - downPixels * unitsPerPixel }))
    const margin = toleranceUnits + (layer.type === 'line' || layer.type === 'circle' ? MAXIMUM_QUERY_RADIUS_PIXELS * unitsPerPixel : 0)
    const candidates = index.query(...queryBounds(layerQuery, margin))

    this.hitLayerFeatures(hits, queried, { layer, layerName, hitTest, layerQuery }, candidates)
  }

  /** Adds the candidates of a layer's feature index that the layer's hit test finds under the query. */
  protected hitLayerFeatures(hits: RenderedHits, queried: QueriedTile, test: LayerHitTest, candidates: Iterable<number>): void {
    const { tileRequest, tile, unitsPerPixel, toleranceUnits } = queried
    const { sourceId, zoom } = tileRequest
    const { layer, layerName, hitTest, layerQuery } = test
    const sourceLayer = tile.layers[layerName]!
    const factor = TILE_EXTENT / sourceLayer.extent

    for (const featureIndex of candidates) {
      const vectorFeature = sourceLayer.feature(featureIndex)
      const id = this.style.featureId(sourceId, layerName, vectorFeature)
      const feature: StyleFeature = { type: vectorFeature.type, properties: vectorFeature.properties, id }

      if (!layer.accepts(zoom, feature) || (hits.filter !== null && !hits.filter.filter({ zoom }, feature))) continue

      const state = this.style.stateOf(sourceId, layerName, id)
      const geometry = scaleGeometry(vectorFeature.loadGeometry(), factor)

      if (hitTest({ layer, feature, state, type: vectorFeature.type, geometry, query: layerQuery, zoom, unitsPerPixel, toleranceUnits })) {
        hits.add(layer, { tileRequest, tile, sourceLayer: layerName, featureIndex }, false)
      }
    }
  }

  /**
   * The labels a tile placed, as drawn. Laid out again when the tile was processed too long ago, or before its raw
   * tile or the style changed (the boxes would no longer match what a fresh bucket draws).
   */
  protected async getPlacedLabels(request: TileRequest, tile: VectorTileLike, layers: readonly CompiledStyleLayer[]): Promise<PlacedLabel[]> {
    const key = bucketKeyOf(request)
    const serial = tileSerial(tile)
    const known = this.placedLabels.get(key)

    if (known?.tileSerial === serial && known.layers === layers) return known.labels

    await this.processTile(request)
    const laidOut = this.placedLabels.get(key)

    // Laid out from another tile or style (it changed meanwhile): the caller starts the query again.
    return laidOut?.tileSerial === serial && laidOut.layers === layers ? laidOut.labels : []
  }

  /**
   * Every feature of a source in the given tiles (MapLibre's `querySourceFeatures`), whether drawn or not, in tile
   * order. A feature crossing tiles is listed once per tile, clipped to each, as in MapLibre.
   */
  async querySourceFeatures(query: SourceFeatureQuery): Promise<SourceFeature[]> {
    const filter = compileQueryFilter(query.filter)
    const features: SourceFeature[] = []

    if (!this.style.isVectorSource(query.sourceId)) return features // raster tiles hold no features

    for (const { x, y, z } of query.tiles) {
      const tileCoordinates = { sourceId: query.sourceId, x, y, z }
      // A tile that fails to load holds no features: the others still answer.
      const tile = await this.rawTiles.getTile(tileCoordinates).catch(() => null)

      if (tile === null) continue

      const names = query.sourceLayer === null ? Object.keys(tile.layers) : [query.sourceLayer]

      for (const name of names) {
        if (addSourceFeatures(this.style, { features, filter, tile, tileCoordinates, name })) return features
      }
    }

    return features
  }
}

/** One source layer of a `querySourceFeatures` tile, and the features found so far. */
interface SourceLayerScan {
  features: SourceFeature[]
  filter: FeatureFilter | null
  tile: VectorTileLike
  tileCoordinates: { sourceId: string; x: number; y: number; z: number }
  name: string
}

/** Adds the features of one source layer of a tile that pass the filter; true once `MAXIMUM_SOURCE_FEATURES` are found. */
const addSourceFeatures = (style: StyleState, { features, filter, tile, tileCoordinates, name }: SourceLayerScan): boolean => {
  const layer = tile.layers[name]

  if (layer === undefined) return false

  for (let index = 0; index < layer.length; index++) {
    const vectorFeature = layer.feature(index)
    const id = style.featureId(tileCoordinates.sourceId, name, vectorFeature)

    if (filter !== null && !filter.filter({ zoom: tileCoordinates.z }, { type: vectorFeature.type, properties: vectorFeature.properties, id })) continue

    features.push(style.toSourceFeature(tileCoordinates, name, vectorFeature, id))
    if (features.length >= MAXIMUM_SOURCE_FEATURES) return true
  }

  return false
}
