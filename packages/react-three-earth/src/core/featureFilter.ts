import { featureFilter } from '@maplibre/maplibre-gl-style-spec'

const SINGLE_GEOMETRY_TYPES: Readonly<Record<string, string>> = { MultiPoint: 'Point', MultiLineString: 'LineString', MultiPolygon: 'Polygon' }

/** What a filter reads of a feature: a GeoJSON feature, or a `SourceFeature`. */
export interface FilterableFeature {
  id?: string | number | null | undefined
  properties?: Record<string, unknown> | null
  geometry?: { type: string } | null
}

/** Tests one feature against a compiled filter, at a zoom (for `['zoom']` in the expression; default 0). */
export type FeatureFilterTest = (feature: FilterableFeature, zoom?: number) => boolean

/**
 * Compiles a MapLibre filter expression (a layer's `filter`, as in `querySourceFeatures`) into a test for any GeoJSON
 * feature, so the app's own data is picked with the same language as the map's. `['geometry-type']` reads the
 * geometry's type, as the map does: a MultiPolygon is a `'Polygon'`, and so on. Throws, stating the fix, on an expression that does not compile.
 * @example
 * ```ts
 * import { createFeatureFilter } from '@earthkit/globe/vector'
 * import type { FeatureCollection } from 'geojson'
 *
 * declare const collection: FeatureCollection
 *
 * const isForest = createFeatureFilter(['all', ['==', ['get', 'landuse'], 'forest'], ['>', ['get', 'area'], 1e4]])
 * const forests = collection.features.filter(feature => isForest(feature))
 * ```
 */
export const createFeatureFilter = (filter: unknown): FeatureFilterTest => {
  let compiled: ReturnType<typeof featureFilter>

  try {
    compiled = featureFilter(filter as never, 'filter')
  } catch (error) {
    throw new Error(
      `createFeatureFilter: the filter does not compile (${(error as Error).message}); write it as a MapLibre filter expression, such as ['==', ['get', 'landuse'], 'forest'].`,
      { cause: error },
    )
  }

  return (feature, zoom = 0) => {
    // As the map reads GeoJSON (through geojson-vt): a MultiPolygon is a 'Polygon', and so on.
    const styleFeature = {
      type: SINGLE_GEOMETRY_TYPES[feature.geometry?.type ?? ''] ?? feature.geometry?.type ?? 'Unknown',
      properties: feature.properties ?? {},
      ...(feature.id !== undefined && feature.id !== null ? { id: feature.id } : {}),
    }

    return compiled.filter({ zoom }, styleFeature as never)
  }
}
