import type { MapStyleSource } from '@earthkit/globe'

/** A GeoJSON geometry, in longitude and latitude degrees: polygons are water, lines are rivers' middles. */
export type InlandWaterGeometry =
  | { type: 'Point'; coordinates: number[] }
  | { type: 'MultiPoint'; coordinates: number[][] }
  | { type: 'LineString'; coordinates: number[][] }
  | { type: 'MultiLineString'; coordinates: number[][][] }
  | { type: 'Polygon'; coordinates: number[][][] }
  | { type: 'MultiPolygon'; coordinates: number[][][][] }
  | { type: 'GeometryCollection'; geometries: InlandWaterGeometry[] }

/** A GeoJSON feature: the app's own, or one read from a map style's source. */
export interface InlandWaterFeature {
  type: 'Feature'
  id?: string | number | null | undefined
  properties: Record<string, unknown> | null
  geometry: InlandWaterGeometry | null
}

/** GeoJSON the app gives: a FeatureCollection, a Feature, or a bare geometry. */
export type InlandWaterData = { type: 'FeatureCollection'; features: readonly InlandWaterFeature[] } | InlandWaterFeature | InlandWaterGeometry

/** Rivers and lakes of a map style's source, read near the camera: vector tiles, PMTiles or GeoJSON. */
export interface InlandWaterSource {
  /** The `MapStyleSource` holding the style; an `Imagery` layer must use it (its worker reads the tiles). */
  mapStyleSource: MapStyleSource
  /** The style's source id (a key of the style's `sources`). */
  sourceId: string
  /** The source layer of the water's polygons, or null for none. Default: `'water'`, as in OpenMapTiles. */
  waterLayer?: string | null
  /** A MapLibre filter expression on those polygons, such as `['!=', ['get', 'class'], 'ocean']`. Default: every polygon. */
  waterFilter?: unknown
  /** The source layer of the rivers' middle lines, drawn downstream as in OpenStreetMap, or null for none. Default: `'waterway'`. */
  flowLayer?: string | null
  /** A MapLibre filter expression on those lines. Default: every line. */
  flowFilter?: unknown
  /** The deepest tile zoom read, near the camera. Default: 14. */
  maximumZoom?: number
}

/** How a river's line is read: each a number, or a function of the feature. */
export interface InlandWaterLineOptions {
  /** How wide the river is, metres. Default: `riverWidthMeters`, from the feature's `width` or its class. */
  lineWidthMeters?: number | ((feature: InlandWaterFeature) => number)
  /** How fast it flows, metres per second, up to 8. Default: 1.2. */
  speedMetersPerSecond?: number | ((feature: InlandWaterFeature) => number)
}

/** Widths of OpenStreetMap's `waterway` classes with no `width`, metres. */
const CLASS_WIDTHS = new Map([
  ['river', 10],
  ['canal', 10],
  ['stream', 2.5],
  ['drain', 1.5],
  ['ditch', 1.5],
])
const OTHER_WIDTH = 4

/**
 * How wide the river of a line is, metres: its `width` (or `width_m`) property, else a usual one for its `waterway` or
 * `class` (river, canal, stream, drain, ditch).
 *
 * @example
 * ```ts
 * import { riverWidthMeters } from '@earthkit/water'
 *
 * const width = riverWidthMeters({ type: 'Feature', properties: { class: 'stream' }, geometry: null }) // 2.5
 * ```
 */
export const riverWidthMeters = (feature: InlandWaterFeature): number => {
  const properties = feature.properties ?? {}
  const width = Number.parseFloat(String(properties['width'] ?? properties['width_m'] ?? ''))

  if (width > 0) return width

  return CLASS_WIDTHS.get(String(properties['waterway'] ?? properties['class'] ?? '')) ?? OTHER_WIDTH
}

/**
 * The features of GeoJSON: a collection's, a feature alone, or a geometry as a feature without properties.
 *
 * @internal
 */
export const featuresOf = (data: InlandWaterData): readonly InlandWaterFeature[] => {
  if (data.type === 'FeatureCollection') return data.features

  if (data.type === 'Feature') return [data]

  return [{ type: 'Feature', properties: {}, geometry: data }]
}

/**
 * Calls back with each polygon and each line of a geometry.
 *
 * @internal
 */
export const visitGeometry = (geometry: InlandWaterGeometry, onPolygon: (rings: number[][][]) => void, onLine: (path: number[][]) => void): void => {
  switch (geometry.type) {
    case 'Polygon':
      return onPolygon(geometry.coordinates)
    case 'MultiPolygon':
      return geometry.coordinates.forEach(onPolygon)
    case 'LineString':
      return onLine(geometry.coordinates)
    case 'MultiLineString':
      return geometry.coordinates.forEach(onLine)
    case 'GeometryCollection':
      return geometry.geometries.forEach(each => visitGeometry(each, onPolygon, onLine))
    case 'Point':
    case 'MultiPoint':
  }
}

/**
 * Checks the water given, throwing an error that states the fix.
 *
 * @internal
 */
export const validateInlandWaterInput = (data: InlandWaterData | null, source: InlandWaterSource | null): void => {
  if (data !== null && source !== null) throw new Error("InlandWater: pass either `data` (the app's GeoJSON) or `source` (a map style's source), not both.")

  if (data !== null && (typeof data !== 'object' || typeof (data as { type?: unknown }).type !== 'string')) {
    throw new Error('InlandWater: `data` must be GeoJSON: a FeatureCollection, a Feature or a geometry, in longitude and latitude degrees.')
  }

  if (source === null) return

  if (typeof source.mapStyleSource?.querySourceFeatures !== 'function') {
    throw new Error('InlandWater: `source.mapStyleSource` must be a MapStyleSource from @earthkit/globe.')
  }

  if (typeof source.sourceId !== 'string' || source.sourceId.length === 0) {
    throw new Error("InlandWater: `source.sourceId` must name one of the style's sources.")
  }

  if (source.waterLayer === null && source.flowLayer === null) {
    throw new Error('InlandWater: `source` reads nothing with both `waterLayer` and `flowLayer` null; name at least one.')
  }
}
