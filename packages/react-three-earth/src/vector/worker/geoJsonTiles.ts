// The tiles of a GeoJSON source in the vector tile worker: its options, its tile features, its clusters' properties.
import { createExpression, featureFilter, type FeatureFilter, type StyleExpression } from '@maplibre/maplibre-gl-style-spec'
import type { Feature, GeoJSON } from 'geojson'
import type { LegacyFeature } from 'geojson-vt'

import type { ShapeTable } from '../ShapeTable.js'
import { boundsRectangles, geoJsonBounds, type GeoJsonFeatureId } from './geoJsonData.js'
import type { MercatorRectangle } from './rectangles.js'
import type { Point } from './ShapeBuilder.js'
import {
  tileFeatureGeometry,
  type TileSourceSpecification,
  type VectorTileFeatureLike,
  type VectorTileLayerLike,
  type VectorTileLike,
} from './tileProviders.js'
import { TILE_EXTENT, TILE_SIZE_PIXELS } from './types.js'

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

export const toTileFeature = (feature: LegacyFeature, id: unknown): VectorTileFeatureLike => {
  const properties = (feature.tags ?? {}) as Record<string, number | string | boolean>
  const loadGeometry = (): Point[][] =>
    feature.type === 1 ? feature.geometry.map(([x, y]) => [{ x, y }]) : feature.geometry.map(ring => ring.map(([x, y]) => ({ x, y })))

  return {
    type: feature.type,
    id: id as LegacyFeature['id'],
    properties,
    loadGeometry,
    bbox: () => {
      let [minimumX, minimumY, maximumX, maximumY] = [Infinity, Infinity, -Infinity, -Infinity]

      for (const ring of loadGeometry()) {
        for (const { x, y } of ring) {
          minimumX = Math.min(minimumX, x)
          minimumY = Math.min(minimumY, y)
          maximumX = Math.max(maximumX, x)
          maximumY = Math.max(maximumY, y)
        }
      }

      return [minimumX, minimumY, maximumX, maximumY]
    },
    toGeoJSON: (x, y, z) => ({ geometry: tileFeatureGeometry(feature.type, loadGeometry(), TILE_EXTENT, { x, y, z }) }),
  }
}
