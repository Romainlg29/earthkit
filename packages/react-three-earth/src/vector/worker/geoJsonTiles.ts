// The tiles of a GeoJSON source in the vector tile worker: its options, its tile features, its clusters' properties.
import { createExpression, featureFilter, type FeatureFilter, type StyleExpression } from '@maplibre/maplibre-gl-style-spec'
import type { Feature, GeoJSON } from 'geojson'
import GeoJSONVT, { type LegacyFeature } from 'geojson-vt'
import Supercluster from 'supercluster'

import type { ShapePrecision } from '../shapes/types.js'
import { ShapeTable } from '../ShapeTable.js'
import { boundsRectangles, geoJsonBounds, toFeatures, type GeoJsonFeatureId } from './geoJsonData.js'
import type { MercatorRectangle } from './rectangles.js'
import type { Point } from './ShapeBuilder.js'
import type { ClusterSettings, TableClusters } from './table/tableClusters.js'
import {
  tileFeatureGeometry,
  type TileSourceSpecification,
  type VectorTileFeatureLike,
  type VectorTileLayerLike,
  type VectorTileLike,
} from './tileProviders.js'
import { resolveUrl, type FetcherContext } from './tileSources.js'
import { TILE_EXTENT, TILE_SIZE_PIXELS, type GeoJsonSourceQuery } from './types.js'

/** The name of the one layer of a GeoJSON source's tiles (MapLibre's, so `['get', …]` code ports as it is). */
export const GEOJSON_LAYER = '_geojsonTileLayer'

/** A `geojson` style source, as MapLibre defines it. */
export interface GeoJsonSourceSpecification extends TileSourceSpecification {
  type: 'geojson'
  /** GeoJSON, a URL (relative to the style) that answers GeoJSON, or a `ShapeTable`. */
  data?: GeoJSON | string | ShapeTable
  maxzoom?: number
  buffer?: number
  tolerance?: number
  cluster?: boolean
  clusterRadius?: number
  clusterMaxZoom?: number
  clusterMinPoints?: number
  /** `{ name: [operator or reduce expression, map expression] }`, as in MapLibre. */
  clusterProperties?: Record<string, [unknown, unknown]>
  lineMetrics?: boolean
  generateId?: boolean
  promoteId?: string
  filter?: unknown
  /**
   * The precision of the `ShapeTable` the worker keeps a URL's or a large collection's data in: `'centimeter'` (the
   * default) or `'full'`.
   * An earthkit extension, not in MapLibre's specification.
   */
  precision?: ShapePrecision
  /**
   * Ids of features left out of the tiles while they stay in the data (an editor draws them itself meanwhile).
   * An earthkit runtime extension, not in MapLibre's specification: `GeoJsonSource.setHiddenFeatureIds` sets it.
   */
  hiddenFeatureIds?: GeoJsonFeatureId[]
}

/** Map pixels per tile unit: GeoJSON options in pixels are multiplied by this. */
export const UNITS_PER_PIXEL = TILE_EXTENT / TILE_SIZE_PIXELS

/** The options of a GeoJSON source, with MapLibre's defaults. */
export interface ResolvedOptions {
  maximumZoom: number
  bufferPixels: number
  tolerancePixels: number
  cluster: boolean
  clusterRadiusPixels: number
  clusterMaximumZoom: number
  clusterMinimumPoints: number
  clusterProperties: Record<string, [unknown, unknown]> | undefined
  lineMetrics: boolean
  generateId: boolean
  promoteId: string | undefined
  filter: unknown
  precision: ShapePrecision | undefined
}

export const resolveOptions = (source: GeoJsonSourceSpecification): ResolvedOptions => {
  const maximumZoom = Math.min(Math.max(source.maxzoom ?? 18, 0), 24)

  return {
    maximumZoom,
    bufferPixels: source.buffer ?? 128,
    tolerancePixels: source.tolerance ?? 0.375,
    cluster: source.cluster === true,
    clusterRadiusPixels: source.clusterRadius ?? 50,
    clusterMaximumZoom: Math.min(source.clusterMaxZoom ?? maximumZoom - 1, maximumZoom - 1),
    clusterMinimumPoints: Math.max(2, source.clusterMinPoints ?? 2),
    clusterProperties: source.clusterProperties,
    lineMetrics: source.lineMetrics === true,
    generateId: source.generateId === true,
    promoteId: typeof source.promoteId === 'string' ? source.promoteId : undefined,
    filter: source.filter,
    precision: source.precision,
  }
}

/** A tile feature, with the id its tile gives it. */
export interface TileEntry {
  feature: LegacyFeature
  id: unknown
}

/** The points supercluster indexes: a Point, or each point of a MultiPoint (with the feature's id and properties). */
export const clusterablePoints = (feature: Feature): Feature[] => {
  const geometry = feature.geometry

  if (geometry?.type === 'Point') return [feature]

  if (geometry?.type !== 'MultiPoint') return []

  return geometry.coordinates.map(coordinates => ({ ...feature, geometry: { type: 'Point', coordinates } }))
}

/** One rectangle (two across the antimeridian) around all the features; none when they have no coordinates. */
export const boxOf = (features: readonly Feature[]): MercatorRectangle[] => {
  const bounds = geoJsonBounds(features)

  return bounds === null ? [] : boundsRectangles(bounds)
}

export const compileFilter = (filter: unknown, sourceId: string): FeatureFilter => {
  try {
    return featureFilter(filter as never, `sources.${sourceId}.filter`)
  } catch (error) {
    throw new Error(
      `GeoJsonSource: the \`filter\` of source "${sourceId}" does not compile (${(error as Error).message}); write it as a MapLibre filter expression.`,
      { cause: error },
    )
  }
}

/**
 * Supercluster's `map` and `reduce` from MapLibre's `clusterProperties`: `{ name: [operator, map expression] }`,
 * where the operator is an expression name (`'+'`, `'max'`…) applied to `['accumulated']` and `['get', name]`,
 * or a whole reduce expression.
 */
export const compileClusterProperties = (clusterProperties: Record<string, [unknown, unknown]>, sourceId: string) => {
  const names = Object.keys(clusterProperties)
  const mapExpressions = new Map<string, StyleExpression>()
  const reduceExpressions = new Map<string, StyleExpression>()
  const compile = (expression: unknown, name: string, role: string): StyleExpression => {
    const result = createExpression(expression, `sources.${sourceId}.clusterProperties.${name}`)

    if (result.result === 'error') {
      throw new Error(
        `GeoJsonSource: the ${role} expression of cluster property "${name}" on source "${sourceId}" does not compile (${result.value.map(error => error.message).join('; ')}).`,
      )
    }

    return result.value
  }

  for (const name of names) {
    const entry = clusterProperties[name]

    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new Error(
        `GeoJsonSource: cluster property "${name}" on source "${sourceId}" must be [operator, map expression], for example ['+', ['get', 'count']].`,
      )
    }

    const [operator, map] = entry

    mapExpressions.set(name, compile(map, name, 'map'))
    reduceExpressions.set(name, compile(typeof operator === 'string' ? [operator, ['accumulated'], ['get', name]] : operator, name, 'reduce'))
  }

  const globals: { zoom: number; accumulated: unknown } = { zoom: 0, accumulated: null }
  const feature: { properties: Record<string, unknown> } = { properties: {} }

  return {
    map: (properties: Record<string, unknown>) => {
      feature.properties = properties

      return Object.fromEntries(names.map(name => [name, mapExpressions.get(name)!.evaluate(globals as never, feature as never)]))
    },
    reduce: (accumulated: ClusterPropertyValues, properties: Readonly<Record<string, unknown>>) => {
      feature.properties = properties as Record<string, unknown>
      for (const name of names) {
        globals.accumulated = accumulated[name]
        accumulated[name] = reduceExpressions.get(name)!.evaluate(globals as never, feature as never)
      }
    },
  }
}

/** Supercluster's properties of a cluster: its own plain object, which `reduce` updates in place. */
type ClusterPropertyValues = Record<string, unknown>

const fetchGeoJson = async (url: string, context: FetcherContext): Promise<GeoJSON> => {
  const absolute = resolveUrl(url, context.baseUrl)
  const response = await context.fetch(absolute, { headers: context.requestHeaders }, 'Source')

  if (!response.ok) throw new Error(`GeoJsonSource: ${absolute} answered ${response.status}.`)

  return (await response.json()) as GeoJSON
}

/** Fewer features than this draw as fast from objects. */
const MINIMUM_TABLE_FEATURES = 1000
/** With more properties than this per feature, writing the columns takes longer than the tiles save. */
const MAXIMUM_TABLE_PROPERTIES = 16
const SAMPLED_FEATURES = 100

/** Whether GeoJSON objects draw sooner once turned into a table: many features, with few properties each. */
const drawsSoonerAsTable = (data: GeoJSON): boolean => {
  const features = toFeatures(data)

  if (features.length < MINIMUM_TABLE_FEATURES) return false

  const step = Math.floor(features.length / SAMPLED_FEATURES)
  let properties = 0

  for (let i = 0; i < SAMPLED_FEATURES; i++) properties += Object.keys(features[i * step]?.properties ?? {}).length

  return properties <= MAXIMUM_TABLE_PROPERTIES * SAMPLED_FEATURES
}

/** GeoJSON as a table, so the worker can free the objects; data a table cannot hold stays as objects. */
const tableOrData = (data: GeoJSON, precision: ShapePrecision | undefined): GeoJSON | ShapeTable => {
  try {
    return ShapeTable.fromGeoJson(data, precision === undefined ? {} : { precision })
  } catch {
    return data
  }
}

/** Caught here: `tableOrData` would take the table's own error for data it cannot hold. */
const checkPrecision = (precision: unknown, sourceId: string): void => {
  if (precision !== undefined && precision !== 'centimeter' && precision !== 'full') {
    throw new Error(`GeoJsonSource: source "${sourceId}" has an unknown precision ${JSON.stringify(precision)}; use 'centimeter' or 'full'.`)
  }
}

/** The data as the source keeps it: a URL's and large collections as a table, other data as it is. */
export const readData = async (
  data: GeoJSON | string | ShapeTable,
  precision: ShapePrecision | undefined,
  sourceId: string,
  context: FetcherContext,
): Promise<GeoJSON | ShapeTable> => {
  if (typeof data !== 'string' && (data instanceof ShapeTable || !drawsSoonerAsTable(data))) return data

  checkPrecision(precision, sourceId)

  return tableOrData(typeof data === 'string' ? await fetchGeoJson(data, context) : data, precision)
}

/** A cluster query, answered by supercluster or by a table's clusters. */
export const answerClusterQuery = (clusters: Supercluster | TableClusters, query: GeoJsonSourceQuery, sourceId: string): unknown => {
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
      `GeoJsonSource: source "${sourceId}" has no cluster ${query.clusterId} (${(error as Error).message}); use a \`cluster_id\` of a feature drawn now.`,
      { cause: error },
    )
  }
}

/** The tile index of one data set: geojson-vt for shapes, supercluster for clustered points. */
export interface TileIndex {
  getTile(z: number, x: number, y: number): { features: LegacyFeature[] } | null
}

/** A geojson-vt index over features, with the source's options. */
export const cutGeoJson = (drawn: Feature[], options: ResolvedOptions): TileIndex =>
  new GeoJSONVT(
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

/** Supercluster's options from the source's, shared by features and tables. */
export const clusterSettingsOf = (options: ResolvedOptions, sourceId: string): ClusterSettings => {
  const properties = options.clusterProperties === undefined ? undefined : compileClusterProperties(options.clusterProperties, sourceId)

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

export const clusterGeoJson = (drawn: readonly Feature[], { supercluster, map }: ClusterSettings): Supercluster => {
  const points = drawn.flatMap(feature => clusterablePoints(feature))

  return new Supercluster({ ...supercluster, ...(map === undefined ? {} : { map }) } as never).load(points as never)
}

/** A geojson-vt or supercluster tile, shaped like a decoded vector tile with one layer. */
export class GeoJsonTile implements VectorTileLike {
  readonly layers: Record<string, VectorTileLayerLike>

  constructor(entries: TileEntry[]) {
    // Each feature object is built on first use: processing asks for it once per style layer.
    const features = new Array<VectorTileFeatureLike | undefined>(entries.length)
    const layer: VectorTileLayerLike = {
      extent: TILE_EXTENT,
      length: entries.length,
      feature: index => (features[index] ??= toTileFeature(entries[index]!.feature, entries[index]!.id)),
    }

    this.layers = { [GEOJSON_LAYER]: layer }
  }
}

/** Read from the tile's own arrays: every fill and line is asked, so no point object is made. */
const boxOfGeometry = (feature: LegacyFeature): number[] => {
  const rings = (feature.type === 1 ? [feature.geometry] : feature.geometry) as ReadonlyArray<ReadonlyArray<readonly number[]>>
  const box = [Infinity, Infinity, -Infinity, -Infinity]

  for (const ring of rings) {
    for (const point of ring) {
      box[0] = Math.min(box[0]!, point[0]!)
      box[1] = Math.min(box[1]!, point[1]!)
      box[2] = Math.max(box[2]!, point[0]!)
      box[3] = Math.max(box[3]!, point[1]!)
    }
  }

  return box
}

export const toTileFeature = (feature: LegacyFeature, id: unknown): VectorTileFeatureLike => {
  const properties = (feature.tags ?? {}) as Record<string, number | string | boolean>
  const loadGeometry = (): Point[][] =>
    feature.type === 1 ? feature.geometry.map(([x, y]) => [{ x, y }]) : feature.geometry.map(ring => ring.map(([x, y]) => ({ x, y })))

  return {
    type: feature.type,
    id: id as LegacyFeature['id'],
    properties,
    loadGeometry,
    bbox: () => boxOfGeometry(feature),
    toGeoJSON: (x, y, z) => ({ geometry: tileFeatureGeometry(feature.type, loadGeometry(), TILE_EXTENT, { x, y, z }) }),
  }
}

/** One tile of two tiles' features, the second's drawn over the first's. */
export const joinTiles = (under: VectorTileLike | null, over: VectorTileLike): VectorTileLike => {
  const below = under?.layers[GEOJSON_LAYER]
  const above = over.layers[GEOJSON_LAYER]!

  if (below === undefined) return over

  const layer: VectorTileLayerLike = {
    extent: below.extent,
    length: below.length + above.length,
    feature: index => (index < below.length ? below.feature(index) : above.feature(index - below.length)),
  }

  return { layers: { [GEOJSON_LAYER]: layer } }
}
