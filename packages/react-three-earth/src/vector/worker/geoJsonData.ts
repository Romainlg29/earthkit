/**
 * GeoJSON helpers shared by the main thread (the style document) and the vector tile worker. Worker-safe: no
 * three.js, no DOM.
 */

import type { Feature, GeoJSON, Geometry, GeoJsonProperties } from 'geojson'

import { boundsToMercatorRectangles, type MercatorRectangle } from './rectangles.js'

/** A feature id, as in GeoJSON (or the property named by `promoteId`). */
export type GeoJsonFeatureId = string | number

/** One feature's change in `updateData`, as in MapLibre's `GeoJSONFeatureDiff`. */
export interface GeoJsonFeatureUpdate {
  id: GeoJsonFeatureId
  /** Replaces the feature's geometry. */
  newGeometry?: Geometry
  /** Drops every property before `addOrUpdateProperties` applies. */
  removeAllProperties?: boolean
  /** Property names to drop. */
  removeProperties?: string[]
  /** Properties to set. */
  addOrUpdateProperties?: Array<{ key: string; value: unknown }>
}

/**
 * A change to a GeoJSON source's features, by id, as in MapLibre's `GeoJSONSourceDiff`. Applied in this order:
 * `removeAll`, `remove`, `add`, `update`. Every feature needs an id (its `id`, or the `promoteId` property).
 * @example const diff = { add: [{ type: 'Feature', id: 'bus-12', geometry: { type: 'Point', coordinates: [2.35, 48.85] }, properties: {} }], remove: ['bus-7'] }
 */
export interface GeoJsonSourceDiff {
  removeAll?: boolean
  remove?: GeoJsonFeatureId[]
  /** New features; one with the id of an existing feature replaces it. */
  add?: Feature[]
  update?: GeoJsonFeatureUpdate[]
}

/** A longitude-latitude box, in degrees: west, south, east, north. */
export type GeoJsonBounds = [number, number, number, number]

/**
 * GeoJSON as a list of features: a geometry becomes a feature with no properties.
 *
 * @internal
 */
export const toFeatures = (data: GeoJSON | null | undefined): Feature[] => {
  if (data === null || data === undefined || typeof data !== 'object') return []

  if (data.type === 'FeatureCollection') return Array.isArray(data.features) ? data.features : []

  if (data.type === 'Feature') return [data]

  return [{ type: 'Feature', geometry: data, properties: {} }]
}

/**
 * The id `updateData` matches a feature by: its `id`, or the `promoteId` property.
 *
 * @internal
 */
export const geoJsonFeatureId = (feature: Feature, promoteId: string | undefined): GeoJsonFeatureId | undefined => {
  const id = promoteId === undefined ? feature.id : (feature.properties?.[promoteId] as unknown)

  return typeof id === 'string' || typeof id === 'number' ? id : undefined
}

/** What applying a diff did: the new features, and the features that changed (before and after the change). */
export interface AppliedGeoJsonDiff {
  features: Feature[]
  /** Removed features, and updated ones as they were. */
  before: Feature[]
  /** Added features, and updated ones as they are now. */
  after: Feature[]
}

/**
 * The id index of a feature list a diff produced, so the next diff on that list costs O(changes) for the lookups,
 * not O(features). Taken (deleted) by the next diff: a list's index is never shared.
 */
const featureIndexes = new WeakMap<readonly Feature[], { promoteId: string | undefined; byId: Map<GeoJsonFeatureId, Feature> }>()

/**
 * Applies a diff to a list of features, without changing it (or its features). Throws an error that states the fix
 * when a feature has no id or an update names no feature.
 *
 * @internal
 */
export const applyGeoJsonDiff = (
  features: readonly Feature[],
  diff: GeoJsonSourceDiff,
  promoteId: string | undefined,
  sourceId: string,
): AppliedGeoJsonDiff => {
  const diffing: DiffContext = { byId: new Map(), before: [], after: [], promoteId, sourceId }

  if (diff.removeAll === true) {
    for (const feature of features) diffing.before.push(feature)
  } else {
    diffing.byId = takeFeatureIndex(features, diffing)
  }

  for (const id of diff.remove ?? []) removeFeature(diffing, id)

  for (const feature of diff.add ?? []) addFeature(diffing, feature)

  for (const update of diff.update ?? []) updateFeature(diffing, update)

  const result = [...diffing.byId.values()]

  featureIndexes.set(result, { promoteId, byId: diffing.byId })

  return { features: result, before: diffing.before, after: diffing.after }
}

/** The state of one `applyGeoJsonDiff` call. */
interface DiffContext {
  byId: Map<GeoJsonFeatureId, Feature>
  before: Feature[]
  after: Feature[]
  promoteId: string | undefined
  sourceId: string
}

const missingIdMessage = (sourceId: string): string =>
  `updateGeoJsonSourceData: source "${sourceId}" has a feature without an id; give every feature an \`id\` (or set \`promoteId\`) to update it by id, or call setData instead.`

const requireFeatureId = (feature: Feature, diffing: DiffContext): GeoJsonFeatureId => {
  const id = geoJsonFeatureId(feature, diffing.promoteId)

  if (id === undefined) throw new Error(missingIdMessage(diffing.sourceId))

  return id
}

/** The list's id index if the last diff left one that still matches, otherwise a new one. */
const takeFeatureIndex = (features: readonly Feature[], diffing: DiffContext): Map<GeoJsonFeatureId, Feature> => {
  const index = featureIndexes.get(features)

  featureIndexes.delete(features)
  // A size mismatch means the list was changed in place (a push or a splice): rebuild the index.
  if (index !== undefined && index.promoteId === diffing.promoteId && index.byId.size === features.length) return index.byId

  const byId = new Map<GeoJsonFeatureId, Feature>()

  for (const feature of features) byId.set(requireFeatureId(feature, diffing), feature)

  return byId
}

const removeFeature = (diffing: DiffContext, id: GeoJsonFeatureId): void => {
  const removed = diffing.byId.get(id)

  if (removed === undefined) return

  diffing.byId.delete(id)
  diffing.before.push(removed)
}

const addFeature = (diffing: DiffContext, feature: Feature): void => {
  const id = requireFeatureId(feature, diffing)
  const replaced = diffing.byId.get(id)

  if (replaced !== undefined) diffing.before.push(replaced)

  diffing.byId.set(id, feature)
  diffing.after.push(feature)
}

const updateFeature = (diffing: DiffContext, update: GeoJsonFeatureUpdate): void => {
  const current = diffing.byId.get(update.id)

  if (current === undefined) {
    throw new Error(
      `updateGeoJsonSourceData: source "${diffing.sourceId}" has no feature with id ${JSON.stringify(update.id)} to update; add it with \`add\` first.`,
    )
  }

  let properties: GeoJsonProperties = update.removeAllProperties === true ? {} : { ...current.properties }

  for (const name of update.removeProperties ?? []) delete properties[name]

  if (update.addOrUpdateProperties !== undefined) {
    properties = { ...properties }
    for (const { key, value } of update.addOrUpdateProperties) properties[key] = value
  }

  const next: Feature = { ...current, geometry: update.newGeometry ?? current.geometry, properties }

  diffing.byId.set(update.id, next)
  diffing.before.push(current)
  diffing.after.push(next)
}

/**
 * The box around the features' coordinates, or null when they have none. Longitudes are not wrapped.
 *
 * @internal
 */
export const geoJsonBounds = (features: readonly Feature[]): GeoJsonBounds | null => {
  const bounds: GeoJsonBounds = [Infinity, Infinity, -Infinity, -Infinity]
  const visit = (coordinates: unknown): void => {
    if (!Array.isArray(coordinates)) return

    if (typeof coordinates[0] === 'number') {
      const [longitude, latitude] = coordinates as number[]

      if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return

      bounds[0] = Math.min(bounds[0], longitude!)
      bounds[1] = Math.min(bounds[1], latitude!)
      bounds[2] = Math.max(bounds[2], longitude!)
      bounds[3] = Math.max(bounds[3], latitude!)

      return
    }

    for (const child of coordinates) visit(child)
  }
  const visitGeometry = (geometry: Geometry | null | undefined): void => {
    if (geometry === null || geometry === undefined) return

    if (geometry.type === 'GeometryCollection') for (const child of geometry.geometries) visitGeometry(child)
    else visit(geometry.coordinates)
  }

  for (const feature of features) visitGeometry(feature.geometry)

  return bounds[0] <= bounds[2] ? bounds : null
}

/** Above this many rectangles, a change redraws the one box around them all instead. */
const MAXIMUM_RECTANGLES = 32

/**
 * The Web Mercator rectangles that features cover, one or two per feature (two across the antimeridian), merged
 * into one box when there are many. Empty when the features have no coordinates.
 *
 * @internal
 */
export const featureRectangles = (features: readonly Feature[]): MercatorRectangle[] => {
  const rectangles: MercatorRectangle[] = []

  for (const feature of features) {
    const bounds = geoJsonBounds([feature])

    if (bounds !== null) rectangles.push(...boundsRectangles(bounds))
  }

  if (rectangles.length <= MAXIMUM_RECTANGLES) return rectangles

  const all = geoJsonBounds(features)

  return all === null ? [] : boundsRectangles(all)
}

/**
 * Rectangles of a longitude-latitude box; latitudes past the poles are clamped.
 *
 * @internal
 */
export const boundsRectangles = ([west, south, east, north]: GeoJsonBounds): MercatorRectangle[] => {
  const clampedSouth = Math.max(-90, Math.min(90, south))
  const clampedNorth = Math.max(-90, Math.min(90, north))

  // A box wider than the world spans every longitude; otherwise the span runs east from `west`.
  if (east - west >= 360) return boundsToMercatorRectangles({ westDegrees: -180, southDegrees: clampedSouth, eastDegrees: 180, northDegrees: clampedNorth })

  return boundsToMercatorRectangles({ westDegrees: west, southDegrees: clampedSouth, eastDegrees: west + (east - west), northDegrees: clampedNorth })
}
