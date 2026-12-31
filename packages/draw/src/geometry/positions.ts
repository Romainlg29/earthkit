import earcut from 'earcut'
import type { Position } from 'geojson'
import { EARTH_MEAN_RADIUS_METERS, greatCircleDistanceMeters } from '@earthkit/globe/geodesy'
import { type GeographicBounds, type GeographicTuple } from '@earthkit/globe'

import type { DrawFeature, DrawGeometry, LongitudeLatitude } from '../types.js'

/**
 * Mean Earth radius, for distances along the ground, in metres: the globe's `EARTH_MEAN_RADIUS_METERS`.
 *
 * @example
 * ```ts
 * import { EARTH_RADIUS_METERS } from '@earthkit/draw/geometry'
 * const circumferenceMeters = 2 * Math.PI * EARTH_RADIUS_METERS
 * ```
 */
export const EARTH_RADIUS_METERS = EARTH_MEAN_RADIUS_METERS
const MAXIMUM_MERCATOR_LATITUDE_DEGREES = 85.051129
const DEGREES = Math.PI / 180

/** A point in normalised Web Mercator: x from 0 (180° W) to 1 (180° E), y from 0 (south) to 1 (north). */
export interface MercatorCoordinate {
  x: number
  y: number
}

/**
 * Normalised Web Mercator of a position. Longitudes outside ±180° give x outside 0 to 1 (kept unwrapped).
 *
 * @example
 * ```ts
 * import { toMercator } from '@earthkit/draw/geometry'
 * const { x, y } = toMercator([6.14, 46.2])
 * ```
 */
export const toMercator = ([longitudeDegrees, latitudeDegrees]: readonly number[] | LongitudeLatitude): MercatorCoordinate => {
  const latitude = Math.min(Math.max(latitudeDegrees!, -MAXIMUM_MERCATOR_LATITUDE_DEGREES), MAXIMUM_MERCATOR_LATITUDE_DEGREES) * DEGREES

  return { x: (longitudeDegrees! + 180) / 360, y: 0.5 + Math.log(Math.tan(Math.PI / 4 + latitude / 2)) / (2 * Math.PI) }
}

/**
 * The position of a normalised Web Mercator point.
 *
 * @example
 * ```ts
 * import { fromMercator } from '@earthkit/draw/geometry'
 * const [longitude, latitude] = fromMercator({ x: 0.5, y: 0.5 }) // [0, 0]
 * ```
 */
export const fromMercator = ({ x, y }: MercatorCoordinate): LongitudeLatitude => {
  return [x * 360 - 180, (2 * Math.atan(Math.exp((y - 0.5) * 2 * Math.PI)) - Math.PI / 2) / DEGREES]
}

/**
 * `longitude` moved by whole turns to within 180° of `reference`.
 *
 * @example
 * ```ts
 * import { unwrapLongitudeNear } from '@earthkit/draw/geometry'
 * unwrapLongitudeNear(-179, 179) // 181
 * ```
 */
export const unwrapLongitudeNear = (longitude: number, reference: number): number => {
  return longitude - Math.round((longitude - reference) / 360) * 360
}

/**
 * Longitude back in -180° to 180°.
 *
 * @example
 * ```ts
 * import { wrapLongitude } from '@earthkit/draw/geometry'
 * wrapLongitude(181) // -179
 * ```
 */
export const wrapLongitude = (longitude: number): number => {
  const wrapped = ((((longitude + 180) % 360) + 360) % 360) - 180

  return wrapped === -180 && longitude > 0 ? 180 : wrapped
}

/**
 * The positions with each longitude within 180° of the one before, so a line over the antimeridian stays continuous.
 *
 * @example
 * ```ts
 * import { unwrapPositions } from '@earthkit/draw/geometry'
 * unwrapPositions([[179, 0], [-179, 1]]) // [[179, 0], [181, 1]]
 * ```
 */
export const unwrapPositions = (positions: readonly (readonly number[])[]): LongitudeLatitude[] => {
  const result: LongitudeLatitude[] = []
  let previous: number | null = null

  for (const position of positions) {
    const longitude: number = previous === null ? position[0]! : unwrapLongitudeNear(position[0]!, previous)

    result.push([longitude, position[1]!])
    previous = longitude
  }

  return result
}

/**
 * Great-circle distance between two positions, in metres (the globe's `greatCircleDistanceMeters`).
 *
 * @example
 * ```ts
 * import { distanceMeters } from '@earthkit/draw/geometry'
 * const meters = distanceMeters([6.14, 46.2], [2.35, 48.86])
 * ```
 */
export const distanceMeters = (from: readonly number[], to: readonly number[]): number => {
  // GeoJSON positions are longitude and latitude first; the cast avoids copying them into a tuple.
  return greatCircleDistanceMeters(from as GeographicTuple, to as GeographicTuple)
}

/**
 * The lines of a geometry: a line string's coordinates, or the rings (closed) of its polygons. Points have none.
 *
 * @example
 * ```ts
 * import { type DrawGeometry } from '@earthkit/draw'
 * import { type Polygon } from 'geojson'
 * import { geometryLines } from '@earthkit/draw/geometry'
 * const polygon: DrawGeometry = { type: 'Polygon', coordinates: [[[6.14, 46.2], [6.15, 46.2], [6.15, 46.21], [6.14, 46.21], [6.14, 46.2]]] }
 * const lines = geometryLines(polygon) // one closed ring
 * ```
 */
export const geometryLines = (geometry: DrawGeometry): LongitudeLatitude[][] => {
  if (geometry.type === 'LineString') return [unwrapPositions(geometry.coordinates)]

  if (geometry.type === 'Polygon') return geometry.coordinates.map(ring => unwrapPositions(ring))

  if (geometry.type === 'MultiPolygon') return geometry.coordinates.flatMap(polygon => polygon.map(ring => unwrapPositions(ring)))

  return []
}

/**
 * The polygons of a geometry, each as its rings (closed, longitudes unwrapped): one for a polygon, none for points and lines.
 *
 * @example
 * ```ts
 * import { type DrawGeometry } from '@earthkit/draw'
 * import { type Polygon } from 'geojson'
 * import { geometryPolygons } from '@earthkit/draw/geometry'
 * const polygon: DrawGeometry = { type: 'Polygon', coordinates: [[[6.14, 46.2], [6.15, 46.2], [6.15, 46.21], [6.14, 46.21], [6.14, 46.2]]] }
 * const polygons = geometryPolygons(polygon)
 * ```
 */
export const geometryPolygons = (geometry: DrawGeometry): LongitudeLatitude[][][] => {
  if (geometry.type === 'Polygon') return [geometry.coordinates.map(ring => unwrapPositions(ring))]

  if (geometry.type === 'MultiPolygon') return geometry.coordinates.map(polygon => polygon.map(ring => unwrapPositions(ring)))

  return []
}

/**
 * Every position of a geometry, as stored (altitudes and the closing positions of rings included).
 *
 * @example
 * ```ts
 * import { type DrawGeometry } from '@earthkit/draw'
 * import { type Polygon } from 'geojson'
 * import { storedPositions } from '@earthkit/draw/geometry'
 * const polygon: DrawGeometry = { type: 'Polygon', coordinates: [[[6.14, 46.2], [6.15, 46.2], [6.15, 46.21], [6.14, 46.21], [6.14, 46.2]]] }
 * const positions = storedPositions(polygon)
 * ```
 */
export const storedPositions = (geometry: DrawGeometry): Position[] => {
  if (geometry.type === 'Point') return [geometry.coordinates]

  if (geometry.type === 'LineString') return geometry.coordinates

  if (geometry.type === 'Polygon') return geometry.coordinates.flat()

  return geometry.coordinates.flat(2)
}

/**
 * The geometry with every position mapped (closing positions too: they map like the first, so rings stay closed).
 *
 * @example
 * ```ts
 * import { type DrawGeometry } from '@earthkit/draw'
 * import { type Polygon } from 'geojson'
 * import { mapGeometryPositions } from '@earthkit/draw/geometry'
 * const polygon: DrawGeometry = { type: 'Polygon', coordinates: [[[6.14, 46.2], [6.15, 46.2], [6.15, 46.21], [6.14, 46.21], [6.14, 46.2]]] }
 * const raised = mapGeometryPositions(polygon, ([longitude, latitude]) => [longitude!, latitude!, 100])
 * ```
 */
export const mapGeometryPositions = <GeometryType extends DrawGeometry>(geometry: GeometryType, convert: (position: Position) => Position): GeometryType => {
  const mapped: DrawGeometry =
    geometry.type === 'Point'
      ? { type: 'Point', coordinates: convert(geometry.coordinates) }
      : geometry.type === 'LineString'
        ? { type: 'LineString', coordinates: geometry.coordinates.map(position => convert(position)) }
        : geometry.type === 'Polygon'
          ? { type: 'Polygon', coordinates: geometry.coordinates.map(ring => ring.map(position => convert(position))) }
          : { type: 'MultiPolygon', coordinates: geometry.coordinates.map(polygon => polygon.map(ring => ring.map(position => convert(position)))) }

  return mapped as GeometryType
}

/**
 * Whether a position has an altitude: a finite third coordinate.
 *
 * @example
 * ```ts
 * import { hasAltitude } from '@earthkit/draw/geometry'
 * hasAltitude([6.14, 46.2, 100]) // true
 * ```
 */
export const hasAltitude = (position: Position): boolean => {
  return position.length > 2 && Number.isFinite(position[2])
}

/**
 * The lowest altitude among a geometry's positions, or null when none has one (it drapes on the terrain). A geometry
 * with altitudes stands at them, and its positions without one stand at this altitude.
 *
 * @internal
 */
export const lowestAltitude = (geometry: DrawGeometry): number | null => {
  lowestFound[0] = Infinity
  // Loops over the rings, not `storedPositions(geometry)`: that flattens into a new array, and hit tests run on every pointer move.
  if (geometry.type === 'Point') lowerToPosition(geometry.coordinates)
  else if (geometry.type === 'LineString') lowerToLine(geometry.coordinates)
  else if (geometry.type === 'Polygon') lowerToRings(geometry.coordinates)
  else for (let index = 0; index < geometry.coordinates.length; index++) lowerToRings(geometry.coordinates[index]!)

  // Only finite altitudes lower it. Not `Number.isFinite`: V8's mid tier boxes a number it passes to a builtin.
  return lowestFound[0]! < Infinity ? lowestFound[0]! : null
}

/** The lowest altitude found so far, in a typed array: a number passed to or returned from a call can be boxed on the heap. */
const lowestFound = new Float64Array(1)

const lowerToPosition = (position: Position): void => {
  if (hasAltitude(position) && position[2]! < lowestFound[0]!) lowestFound[0] = position[2]!
}

const lowerToLine = (line: readonly Position[]): void => {
  for (let index = 0; index < line.length; index++) lowerToPosition(line[index]!)
}

// Indexed loops in the hit test's helpers: V8's mid tier allocates the iterator of a `for...of`.
const lowerToRings = (rings: readonly Position[][]): void => {
  for (let index = 0; index < rings.length; index++) lowerToLine(rings[index]!)
}

/**
 * Whether every position of the geometry has an altitude. Allocates nothing.
 *
 * @internal
 */
export const everyPositionHasAltitude = (geometry: DrawGeometry): boolean => {
  if (geometry.type === 'Point') return hasAltitude(geometry.coordinates)

  if (geometry.type === 'LineString') return everyOnLine(geometry.coordinates)

  if (geometry.type === 'Polygon') return everyOnRings(geometry.coordinates)

  for (let index = 0; index < geometry.coordinates.length; index++) if (!everyOnRings(geometry.coordinates[index]!)) return false

  return true
}

const everyOnRings = (rings: readonly Position[][]): boolean => {
  for (let index = 0; index < rings.length; index++) if (!everyOnLine(rings[index]!)) return false

  return true
}

const everyOnLine = (line: readonly Position[]): boolean => {
  for (let index = 0; index < line.length; index++) if (!hasAltitude(line[index]!)) return false

  return true
}

/**
 * A geometry's lines as stored (altitudes kept): a line string, or every ring of its polygons. None for a point.
 *
 * @internal
 */
export const storedLines = (geometry: DrawGeometry): Position[][] => {
  if (geometry.type === 'Point') return []

  if (geometry.type === 'LineString') return [geometry.coordinates]

  if (geometry.type === 'Polygon') return geometry.coordinates

  return geometry.coordinates.flat()
}

/**
 * Every position of a geometry, flattened.
 *
 * @example
 * ```ts
 * import { type DrawGeometry } from '@earthkit/draw'
 * import { type Polygon } from 'geojson'
 * import { geometryPositions } from '@earthkit/draw/geometry'
 * const polygon: DrawGeometry = { type: 'Polygon', coordinates: [[[6.14, 46.2], [6.15, 46.2], [6.15, 46.21], [6.14, 46.21], [6.14, 46.2]]] }
 * const positions = geometryPositions(polygon)
 * ```
 */
export const geometryPositions = (geometry: DrawGeometry): LongitudeLatitude[] => {
  if (geometry.type === 'Point') return [[geometry.coordinates[0]!, geometry.coordinates[1]!]]

  return geometryLines(geometry).flat()
}

/**
 * The bounds of a geometry, in degrees. East may pass 180° for a geometry over the antimeridian.
 *
 * @example
 * ```ts
 * import { type DrawGeometry } from '@earthkit/draw'
 * import { type Polygon } from 'geojson'
 * import { geometryBounds } from '@earthkit/draw/geometry'
 * const polygon: DrawGeometry = { type: 'Polygon', coordinates: [[[6.14, 46.2], [6.15, 46.2], [6.15, 46.21], [6.14, 46.21], [6.14, 46.2]]] }
 * const { westDegrees, southDegrees, eastDegrees, northDegrees } = geometryBounds(polygon)
 * ```
 */
export const geometryBounds = (geometry: DrawGeometry): GeographicBounds => {
  let westDegrees = Infinity
  let southDegrees = Infinity
  let eastDegrees = -Infinity
  let northDegrees = -Infinity

  for (const [longitude, latitude] of geometryPositions(geometry)) {
    westDegrees = Math.min(westDegrees, longitude)
    eastDegrees = Math.max(eastDegrees, longitude)
    southDegrees = Math.min(southDegrees, latitude)
    northDegrees = Math.max(northDegrees, latitude)
  }

  return { westDegrees, southDegrees, eastDegrees, northDegrees }
}

const boundsByFeature = new WeakMap<DrawFeature, GeographicBounds>()

/**
 * The bounds of a stored feature, measured once. Kept by feature, not by geometry: an app may move a geometry's
 * coordinates in place and add it again, which stores a new feature.
 *
 * @internal
 */
export const featureBounds = (feature: DrawFeature): GeographicBounds => {
  let bounds = boundsByFeature.get(feature)

  if (bounds === undefined) boundsByFeature.set(feature, (bounds = geometryBounds(feature.geometry)))

  return bounds
}

/**
 * `bounds` grown on every side by `fraction` of its size, and at least `minimumDegrees`.
 *
 * @internal
 */
export const padBounds = (bounds: GeographicBounds, fraction: number, minimumDegrees: number): GeographicBounds => {
  const longitudePad = Math.max((bounds.eastDegrees - bounds.westDegrees) * fraction, minimumDegrees)
  const latitudePad = Math.max((bounds.northDegrees - bounds.southDegrees) * fraction, minimumDegrees)

  return {
    westDegrees: bounds.westDegrees - longitudePad,
    eastDegrees: bounds.eastDegrees + longitudePad,
    southDegrees: Math.max(bounds.southDegrees - latitudePad, -90),
    northDegrees: Math.min(bounds.northDegrees + latitudePad, 90),
  }
}

/**
 * The smallest bounds holding both.
 *
 * @internal
 */
export const unionBounds = (first: GeographicBounds | null, second: GeographicBounds | null): GeographicBounds | null => {
  if (first === null) return second

  if (second === null) return first

  return {
    westDegrees: Math.min(first.westDegrees, second.westDegrees),
    southDegrees: Math.min(first.southDegrees, second.southDegrees),
    eastDegrees: Math.max(first.eastDegrees, second.eastDegrees),
    northDegrees: Math.max(first.northDegrees, second.northDegrees),
  }
}

/**
 * Triangles of a polygon in normalised Web Mercator: flat x, y pairs and their indices. Straight edges on the map, as
 * GeoJSON draws them.
 *
 * @example
 * ```ts
 * import { triangulatePolygon } from '@earthkit/draw/geometry'
 * const { vertices, indices } = triangulatePolygon([[[0, 0], [1, 0], [1, 1], [0, 1]]])
 * ```
 */
export const triangulatePolygon = (rings: readonly LongitudeLatitude[][]): { vertices: number[]; indices: number[] } => {
  const vertices: number[] = []
  const holes: number[] = []
  const reference = rings[0]?.[0]?.[0] ?? 0

  for (const [ringIndex, ring] of rings.entries()) {
    if (ringIndex > 0) holes.push(vertices.length / 2)

    // Rings are closed in GeoJSON: the last position repeats the first.
    const open = ring.length > 1 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1] ? ring.slice(0, -1) : ring

    for (const position of open) {
      const { x, y } = toMercator([unwrapLongitudeNear(position[0], reference), position[1]])

      vertices.push(x, y)
    }
  }

  return { vertices, indices: earcut(vertices, holes.length > 0 ? holes : undefined, 2) }
}

/**
 * Whether a point lies inside a polygon (its outer ring, outside its holes), in plain longitude-latitude.
 *
 * @example
 * ```ts
 * import { pointInPolygon } from '@earthkit/draw/geometry'
 * const inside = pointInPolygon([0.5, 0.5], [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]) // true
 * ```
 */
export const pointInPolygon = (point: readonly number[], rings: readonly (readonly (readonly number[])[])[]): boolean => {
  let inside = false
  const reference = rings[0]?.[0]?.[0] ?? point[0]!
  const x = unwrapLongitudeNear(point[0]!, reference)
  const y = point[1]!

  for (let ringIndex = 0; ringIndex < rings.length; ringIndex++) {
    const ring = rings[ringIndex]!

    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
      const xi = ring[index]![0]!
      const yi = ring[index]![1]!
      const xj = ring[previous]![0]!
      const yj = ring[previous]![1]!

      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
    }
  }

  return inside
}

/** A position on a plane, such as the screen in pixels. */
export interface PlanePoint {
  x: number
  y: number
}

/**
 * Distance from a point to a segment, in the same units (screen pixels).
 * @example
 * ```ts
 * import { distanceToSegment } from '@earthkit/draw/geometry'
 * const pixels = distanceToSegment({ x: 5, y: 5 }, { x: 0, y: 0 }, { x: 10, y: 0 }) // 5
 * ```
 */
export const distanceToSegment = (point: PlanePoint, from: PlanePoint, to: PlanePoint): number => {
  const { x: px, y: py } = point
  const { x: ax, y: ay } = from
  const { x: bx, y: by } = to
  const dx = bx - ax
  const dy = by - ay
  const lengthSquared = dx * dx + dy * dy
  const along = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / lengthSquared))
  // Not `Math.hypot`: it allocates on every call.
  const offsetX = px - (ax + along * dx)
  const offsetY = py - (ay + along * dy)

  return Math.sqrt(offsetX * offsetX + offsetY * offsetY)
}

/**
 * A closed ring: the positions with the first repeated at the end.
 *
 * @example
 * ```ts
 * import { closeRing } from '@earthkit/draw/geometry'
 * closeRing([[0, 0], [1, 0], [1, 1]]) // [[0, 0], [1, 0], [1, 1], [0, 0]]
 * ```
 */
export const closeRing = (positions: readonly LongitudeLatitude[]): LongitudeLatitude[] => {
  if (positions.length === 0) return []

  const first = positions[0]!
  const last = positions.at(-1)!

  return first[0] === last[0] && first[1] === last[1] ? [...positions] : [...positions, [first[0], first[1]]]
}
