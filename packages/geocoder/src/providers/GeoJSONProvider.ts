import { EARTH_MEAN_RADIUS_METERS, greatCircleDistanceMeters } from '@earthkit/globe/geodesy'
import { type GeographicBounds, type GeographicTuple } from '@earthkit/globe'
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'

import { matchScore, normalizeText } from '../text.js'
import type { GeocoderService, GeocoderResult, GeocoderReverseOptions, GeocoderSearchOptions } from '../types.js'

/**
 * Reads a text from a feature: a property name, or a function.
 *
 * @example
 * ```ts
 * import { type FeatureText } from '@earthkit/geocoder'
 * const byProperty: FeatureText = 'name'
 * const byFunction: FeatureText = feature => String(feature.properties?.title ?? '')
 * ```
 */
export type FeatureText = string | ((feature: Feature) => string | null | undefined)

/**
 * The options of a `GeoJSONProvider`: `features` is required.
 *
 * @example
 * ```ts
 * import { type GeoJSONProviderOptions } from '@earthkit/geocoder'
 * import { type Feature, type Point } from 'geojson'
 * const options: GeoJSONProviderOptions = {
 *   features: [{ type: 'Feature', properties: { name: 'Mont Blanc' }, geometry: { type: 'Point', coordinates: [6.865, 45.833] } }],
 *   searchProperties: ['alias'],
 * }
 * ```
 */
export interface GeoJSONProviderOptions {
  /** The features to search: a collection or an array. Replace them later with `setFeatures`. */
  features: FeatureCollection | readonly Feature[]
  /** Default: 'geojson'. */
  name?: string
  /** The feature's name, which results show and searches match. Default: the `name` property. */
  nameProperty?: FeatureText
  /** Other properties searches match too (alternative names, codes, tags), never shown. Default: none. */
  searchProperties?: readonly FeatureText[]
  /** The second line of a result. Default: empty. */
  description?: FeatureText
  /** The result's `category`. Default: the geometry's type, in lower case (`'point'`, `'polygon'`). */
  category?: FeatureText
  /** How far from a point or a line a reverse search still finds it. Polygons are found when they contain the position. Default: 500. */
  reverseToleranceMeters?: number
}

/** One searchable feature, prepared once. */
interface IndexEntry {
  feature: Feature
  order: number
  result: GeocoderResult
  /** The normalised texts to match: the name first. */
  texts: string[]
}

const RADIANS = Math.PI / 180

/**
 * Searches features the app already has (its stores, trails, assets), in memory, with no request: names and other
 * properties, case and accent-insensitive, whole names first, then names starting with the query, then words starting
 * with it, then names containing it. Reverse search finds the polygons containing a position and the points and lines
 * near it. Put it first in a `Geocoder`'s providers to show your own places above a service's.
 *
 * @example
 * ```ts
 * import { GeoJSONProvider, Geocoder, PhotonProvider } from '@earthkit/geocoder'
 * import { type Feature, type Point } from 'geojson'
 * const places = new GeoJSONProvider({ features: [{ type: 'Feature', properties: { name: 'Home' }, geometry: { type: 'Point', coordinates: [6.14, 46.2] } }] })
 * const geocoder = new Geocoder({ provider: [places, new PhotonProvider({ url: 'https://photon.komoot.io' })] })
 * ```
 */
export class GeoJSONProvider implements GeocoderService {
  readonly name: string
  readonly autocomplete = true
  /** Answers at once from data that `setFeatures` changes: never cached. */
  readonly cacheable = false
  protected readonly options: GeoJSONProviderOptions
  protected entries: IndexEntry[] = []

  constructor(options: GeoJSONProviderOptions) {
    this.options = options
    this.name = options.name ?? 'geojson'
    this.setFeatures(options.features)
  }

  /** Replaces the features searched. */
  setFeatures(features: FeatureCollection | readonly Feature[]): void {
    const list = 'features' in features ? features.features : features
    const entries: IndexEntry[] = []

    for (let order = 0; order < list.length; order++) {
      const entry = this.createEntry(list[order]!, order)

      if (entry !== null) entries.push(entry)
    }

    this.entries = entries
  }

  /** How many features can be found: those with a geometry and a name. */
  get size(): number {
    return this.entries.length
  }

  search(query: string, { limit, proximity, bounds }: GeocoderSearchOptions): Promise<GeocoderResult[]> {
    const normalized = normalizeText(query)

    if (normalized === '') return Promise.resolve([])

    const queryWords = normalized.split(' ')
    const matches: { entry: IndexEntry; score: number; distance: number }[] = []

    for (const entry of this.entries) {
      if (bounds !== null && bounds !== undefined && !containsPoint(bounds, entry.result.position)) continue

      let score = Number.POSITIVE_INFINITY

      for (const text of entry.texts) score = Math.min(score, matchScore(text, normalized, queryWords))

      if (score === Number.POSITIVE_INFINITY) continue

      const distance = proximity === null || proximity === undefined ? 0 : distanceMeters(proximity, entry.result.position)

      matches.push({ entry, score, distance })
    }

    matches.sort(
      (left, right) =>
        left.score - right.score ||
        left.distance - right.distance ||
        left.entry.result.name.length - right.entry.result.name.length ||
        left.entry.order - right.entry.order,
    )

    return Promise.resolve(matches.slice(0, limit).map(match => match.entry.result))
  }

  reverse(position: GeographicTuple, { limit }: GeocoderReverseOptions): Promise<GeocoderResult[]> {
    const tolerance = this.options.reverseToleranceMeters ?? 500
    const containing: { result: GeocoderResult; area: number }[] = []
    const near: { result: GeocoderResult; distance: number }[] = []

    for (const { feature, result } of this.entries) {
      const geometry = feature.geometry

      if (geometry === null) continue

      const polygons = polygonsOf(geometry)

      if (polygons.length > 0 && result.bounds !== null && containsPoint(result.bounds, position) && polygonContains(polygons, position)) {
        containing.push({ result, area: boundsArea(result.bounds) })
        continue
      }

      if (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') continue

      // A point has no box
      if (result.bounds !== null && boundsDistanceMeters(result.bounds, position) > tolerance + BOUNDS_MARGIN_METERS) continue

      const distance = geometryDistanceMeters(geometry, position)

      if (distance <= tolerance) near.push({ result, distance })
    }

    // The closest point or line first, then the smallest polygon around (the building before the district).
    near.sort((left, right) => left.distance - right.distance)
    containing.sort((left, right) => left.area - right.area)

    return Promise.resolve([...near.map(each => each.result), ...containing.map(each => each.result)].slice(0, limit))
  }

  protected createEntry(feature: Feature, order: number): IndexEntry | null {
    const geometry = feature.geometry

    if (geometry === null || geometry === undefined) return null

    const name = readText(feature, this.options.nameProperty ?? 'name')

    if (name === null) return null

    const bounds = geometryBounds(geometry)

    if (bounds === null) return null

    const [longitudeDegrees, latitudeDegrees] = anchorOf(geometry, bounds)
    const texts = [name, ...(this.options.searchProperties ?? []).map(property => readText(feature, property))]
      .filter((text): text is string => text !== null)
      .map(text => normalizeText(text))
    const isPoint = bounds.westDegrees === bounds.eastDegrees && bounds.southDegrees === bounds.northDegrees

    return {
      feature,
      order,
      texts,
      result: {
        id: this.resultId(feature, order),
        name,
        description: readText(feature, this.options.description ?? (() => '')) ?? '',
        position: [longitudeDegrees, latitudeDegrees],
        bounds: isPoint ? null : bounds,
        category: readText(feature, this.options.category ?? (each => each.geometry.type.toLowerCase())),
        provider: this.name,
        raw: feature,
      },
    }
  }

  /** The id of a result; override when a feature's `id` is not stable or unique across the indexed data. */
  protected resultId(feature: Feature, order: number): string {
    return feature.id === undefined || feature.id === null ? `${this.name}:#${order}` : `${this.name}:${feature.id}`
  }
}

/** A point's own position, or the middle of a geometry's box: where a result sits. */
const anchorOf = (geometry: Geometry, bounds: GeographicBounds): GeographicTuple => {
  if (geometry.type === 'Point') return [geometry.coordinates[0] ?? 0, geometry.coordinates[1] ?? 0]

  return [(bounds.westDegrees + bounds.eastDegrees) / 2, (bounds.southDegrees + bounds.northDegrees) / 2]
}

const readText = (feature: Feature, text: FeatureText): string | null => {
  const value: unknown = typeof text === 'function' ? text(feature) : feature.properties?.[text]

  if (typeof value === 'number') return String(value)

  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/** Every position of a geometry, flattened. */
const positionsOf = (geometry: Geometry): Position[] => {
  switch (geometry.type) {
    case 'Point':
      return [geometry.coordinates]
    case 'MultiPoint':
    case 'LineString':
      return geometry.coordinates
    case 'MultiLineString':
    case 'Polygon':
      return geometry.coordinates.flat()
    case 'MultiPolygon':
      return geometry.coordinates.flat(2)
    case 'GeometryCollection':
      return geometry.geometries.flatMap(positionsOf)
  }
}

/**
 * The box around a geometry, or null for an empty one. Does not split across the antimeridian.
 *
 * @example
 * ```ts
 * import { geometryBounds } from '@earthkit/geocoder'
 * import { type LineString } from 'geojson'
 * const bounds = geometryBounds({ type: 'LineString', coordinates: [[6.1, 46.1], [6.3, 46.3]] })
 * ```
 */
export const geometryBounds = (geometry: Geometry): GeographicBounds | null => {
  let westDegrees = Number.POSITIVE_INFINITY
  let southDegrees = Number.POSITIVE_INFINITY
  let eastDegrees = Number.NEGATIVE_INFINITY
  let northDegrees = Number.NEGATIVE_INFINITY

  for (const [longitude, latitude] of positionsOf(geometry)) {
    if (longitude === undefined || latitude === undefined) continue

    westDegrees = Math.min(westDegrees, longitude)
    eastDegrees = Math.max(eastDegrees, longitude)
    southDegrees = Math.min(southDegrees, latitude)
    northDegrees = Math.max(northDegrees, latitude)
  }

  return westDegrees === Number.POSITIVE_INFINITY ? null : { westDegrees, southDegrees, eastDegrees, northDegrees }
}

const containsPoint = (bounds: GeographicBounds, [longitudeDegrees, latitudeDegrees]: GeographicTuple): boolean => {
  if (latitudeDegrees < bounds.southDegrees || latitudeDegrees > bounds.northDegrees) return false

  return bounds.westDegrees <= bounds.eastDegrees
    ? longitudeDegrees >= bounds.westDegrees && longitudeDegrees <= bounds.eastDegrees
    : longitudeDegrees >= bounds.westDegrees || longitudeDegrees <= bounds.eastDegrees
}

const boundsArea = (bounds: GeographicBounds): number => {
  return (bounds.eastDegrees - bounds.westDegrees) * (bounds.northDegrees - bounds.southDegrees)
}

/** Whether a ring holds a position, by the even-odd rule on longitude and latitude. */
const ringContains = (ring: Position[], [longitude, latitude]: GeographicTuple): boolean => {
  let inside = false

  if (ring.length === 0) return false

  const last = ring.at(-1)
  let previousLongitude = last?.[0] ?? 0
  let previousLatitude = last?.[1] ?? 0

  for (let index = 0; index < ring.length; index++) {
    const vertex = ring[index]
    const vertexLongitude = vertex?.[0] ?? 0
    const vertexLatitude = vertex?.[1] ?? 0

    if (
      vertexLatitude > latitude !== previousLatitude > latitude &&
      longitude < ((previousLongitude - vertexLongitude) * (latitude - vertexLatitude)) / (previousLatitude - vertexLatitude) + vertexLongitude
    ) {
      inside = !inside
    }

    previousLongitude = vertexLongitude
    previousLatitude = vertexLatitude
  }

  return inside
}

/** The polygons of a geometry, those inside a collection too. */
const polygonsOf = (geometry: Geometry): Position[][][] => {
  if (geometry.type === 'Polygon') return [geometry.coordinates]

  if (geometry.type === 'MultiPolygon') return geometry.coordinates

  if (geometry.type === 'GeometryCollection') return geometry.geometries.flatMap(polygonsOf)

  return []
}

/** Whether polygons (outer ring, then holes) hold a position. */
const polygonContains = (polygons: Position[][][], position: GeographicTuple): boolean => {
  return polygons.some(([outer, ...holes]) => outer !== undefined && ringContains(outer, position) && !holes.some(hole => ringContains(hole, position)))
}

/**
 * Great-circle distance in metres, by the haversine formula (the globe's `greatCircleDistanceMeters`).
 *
 * @example
 * ```ts
 * import { distanceMeters } from '@earthkit/geocoder'
 * const meters = distanceMeters([6.14, 46.2], [2.35, 48.86])
 * ```
 */
export const distanceMeters = (first: GeographicTuple, second: GeographicTuple): number => {
  return greatCircleDistanceMeters(first, second)
}

/** The lines of a geometry: a line is one, a point or polygon is its positions as one line. */
const linesOf = (geometry: Geometry): Position[][] => {
  if (geometry.type === 'LineString') return [geometry.coordinates]

  if (geometry.type === 'MultiLineString') return geometry.coordinates

  return [positionsOf(geometry)]
}

/** Kept past the tolerance, so that rounding never leaves out a line right at it. */
const BOUNDS_MARGIN_METERS = 0.01

/** Degrees of longitude from one meridian to another, the short way round: -180 to 180. */
const longitudeOffset = (longitude: number, from: number): number => ((longitude - from + 540) % 360) - 180

/** Whether a box reaches a meridian, or is too wide to tell: a line from 179° to -179° crosses 180°, outside its own box. */
const reachesMeridian = ({ westDegrees, eastDegrees }: GeographicBounds, longitude: number): boolean => {
  const widthDegrees = eastDegrees - westDegrees
  const eastward = -longitudeOffset(westDegrees, longitude)

  return widthDegrees >= 180 || (eastward >= 0 && eastward <= widthDegrees)
}

/** How far a box is from a position, never more than what is in it, on the projection of `lineDistanceMeters`. */
const boundsDistanceMeters = (bounds: GeographicBounds, [longitude, latitude]: GeographicTuple): number => {
  const { westDegrees, southDegrees, eastDegrees, northDegrees } = bounds
  const longitudeDegrees = reachesMeridian(bounds, longitude)
    ? 0
    : Math.min(Math.abs(longitudeOffset(westDegrees, longitude)), Math.abs(longitudeOffset(eastDegrees, longitude)))
  const latitudeDegrees = Math.max(southDegrees - latitude, latitude - northDegrees, 0)

  return RADIANS * EARTH_MEAN_RADIUS_METERS * Math.hypot(longitudeDegrees * Math.cos(latitude * RADIANS), latitudeDegrees)
}

/** The distance from a position to a line's vertices, and to its segments when the geometry is a line. */
const lineDistanceMeters = (line: Position[], position: GeographicTuple, isLine: boolean): number => {
  const longitudeScale = RADIANS * EARTH_MEAN_RADIUS_METERS * Math.cos(position[1] * RADIANS)
  const latitudeScale = RADIANS * EARTH_MEAN_RADIUS_METERS
  let best = Number.POSITIVE_INFINITY
  let previousX = 0
  let previousY = 0

  for (let index = 0; index < line.length; index++) {
    const vertex = line[index]
    const x = longitudeOffset(vertex?.[0] ?? 0, position[0]) * longitudeScale
    const y = ((vertex?.[1] ?? 0) - position[1]) * latitudeScale

    best = Math.min(best, Math.hypot(x, y))
    if (isLine && index > 0) best = Math.min(best, segmentDistance(previousX, previousY, x, y))

    previousX = x
    previousY = y
  }

  return best
}

/** The distance from the origin to the segment from start to end, on the flat projection; infinite when it has no length. */
const segmentDistance = (startX: number, startY: number, endX: number, endY: number): number => {
  const dx = endX - startX
  const dy = endY - startY
  const lengthSquared = dx * dx + dy * dy

  if (lengthSquared === 0) return Number.POSITIVE_INFINITY

  const fraction = Math.max(0, Math.min(1, -(startX * dx + startY * dy) / lengthSquared))

  return Math.hypot(startX + fraction * dx, startY + fraction * dy)
}

/** Distance from a position to a point, line or their multi forms, on a local flat projection (fine within kilometres). */
const geometryDistanceMeters = (geometry: Geometry, position: GeographicTuple): number => {
  let best = Number.POSITIVE_INFINITY

  if (geometry.type === 'GeometryCollection') {
    for (const each of geometry.geometries) best = Math.min(best, geometryDistanceMeters(each, position))

    return best
  }

  const isLine = geometry.type === 'LineString' || geometry.type === 'MultiLineString'

  for (const line of linesOf(geometry)) best = Math.min(best, lineDistanceMeters(line, position, isLine))

  return best
}
