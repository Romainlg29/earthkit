import { featureFilter } from '@maplibre/maplibre-gl-style-spec'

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
 * geometry's type. Throws, stating the fix, on an expression that does not compile.
 * @example
 * const isForest = createFeatureFilter(['all', ['==', ['get', 'landuse'], 'forest'], ['>', ['get', 'area'], 1e4]])
 * const forests = collection.features.filter(feature => isForest(feature))
 */
export function createFeatureFilter(filter: unknown): FeatureFilterTest {
  let compiled: ReturnType<typeof featureFilter>
  try {
    compiled = featureFilter(filter as never, 'filter')
  } catch (error) {
    throw new Error(`createFeatureFilter: the filter does not compile (${(error as Error).message}); write it as a MapLibre filter expression, such as ['==', ['get', 'landuse'], 'forest'].`)
  }
  return (feature, zoom = 0) => {
    const styleFeature = { type: feature.geometry?.type ?? 'Unknown', properties: feature.properties ?? {}, ...(feature.id !== undefined && feature.id !== null ? { id: feature.id } : {}) }
    return compiled.filter({ zoom }, styleFeature as never) === true
  }
}
