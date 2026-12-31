import type { Geometry, Position } from 'geojson'

import { polygonsOf } from './rings.js'

/** Below this a Z is "no data". */
const NO_HEIGHT = -1e38

/** The shape types this reads, without their Z or M. */
const POINT = 1
const POLYLINE = 3
const POLYGON = 5
const MULTIPOINT = 8

const short = (): never => {
  throw new RangeError('a shape is shorter than its counts say.')
}

/** `count` positions from `start`, with their heights from `heights` when the shape has Z. */
const positionsAt = (view: DataView, start: number, count: number, heights: number | undefined): Position[] => {
  const positions: Position[] = []

  for (let index = 0; index < count; index++) {
    const x = view.getFloat64(start + 16 * index, true)
    const y = view.getFloat64(start + 16 * index + 8, true)
    const z = heights === undefined ? Number.NaN : view.getFloat64(heights + 8 * index, true)

    positions.push(z > NO_HEIGHT ? [x, y, z] : [x, y])
  }

  return positions
}

const linesOrRings = (view: DataView, type: number, withZ: boolean): { parts: Position[][]; skipped: number } => {
  const partCount = view.byteLength >= 44 ? view.getInt32(36, true) : short()
  const pointCount = view.getInt32(40, true)
  const points = 44 + 4 * partCount
  const heights = points + 16 * pointCount + 16

  const end = withZ ? heights + 8 * pointCount : points + 16 * pointCount

  if (partCount < 0 || pointCount < 0 || end > view.byteLength) short()

  const fewest = type === POLYGON ? 4 : 2
  const parts: Position[][] = []
  let skipped = 0
  // Read in one pass, so parts that repeat each other cannot ask for more positions than the record holds
  let from = 0

  for (let part = 0; part < partCount; part++) {
    const start = view.getInt32(44 + 4 * part, true)
    const end = part + 1 < partCount ? view.getInt32(48 + 4 * part, true) : pointCount

    if (start !== from || end < start || end > pointCount) throw new RangeError('the parts of a shape overlap or leave points out.')

    from = end
    if (end - start < fewest) skipped++
    else parts.push(positionsAt(view, points + 16 * start, end - start, withZ ? heights + 8 * start : undefined))
  }

  return { parts, skipped }
}

/** A shape's geometry in the file's coordinates.
 * @internal */
export interface Shape {
  /** Null for a null or empty shape, undefined for a kind that is not read. */
  geometry: Geometry | null | undefined
  /** Lines or rings with too few points to draw. */
  skipped: number
}

const pointOf = (view: DataView, withZ: boolean): Geometry => {
  if (view.byteLength < (withZ ? 28 : 20)) short()

  return { type: 'Point', coordinates: positionsAt(view, 4, 1, withZ ? 20 : undefined)[0]! }
}

const multiPointOf = (view: DataView, withZ: boolean): Geometry | null => {
  const count = view.byteLength >= 40 ? view.getInt32(36, true) : short()
  const heights = 40 + 16 * count + 16

  if (count < 0 || 40 + 16 * count > view.byteLength || (withZ && heights + 8 * count > view.byteLength)) short()

  return count === 0 ? null : { type: 'MultiPoint', coordinates: positionsAt(view, 40, count, withZ ? heights : undefined) }
}

const multiOf = (view: DataView, type: number, withZ: boolean): Shape => {
  const { parts, skipped } = linesOrRings(view, type, withZ)

  if (parts.length === 0) return { geometry: null, skipped }

  if (type === POLYLINE) {
    const geometry: Geometry = parts.length === 1 ? { type: 'LineString', coordinates: parts[0]! } : { type: 'MultiLineString', coordinates: parts }

    return { geometry, skipped }
  }

  const polygons = polygonsOf(parts)

  return {
    geometry: polygons.length === 1 ? { type: 'Polygon', coordinates: polygons[0]! } : { type: 'MultiPolygon', coordinates: polygons },
    skipped,
  }
}

/** The content of a `.shp` record, after its header. M values are not read.
 * @internal */
export const shapeOf = (bytes: Uint8Array): Shape => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const stored = bytes.length >= 4 ? view.getInt32(0, true) : short()

  if (stored === 0) return { geometry: null, skipped: 0 }

  const type = stored % 10
  const withZ = stored > 10 && stored < 20

  if (![POINT, POLYLINE, POLYGON, MULTIPOINT].includes(type) || stored > 30) return { geometry: undefined, skipped: 0 }

  if (type === POINT) return { geometry: pointOf(view, withZ), skipped: 0 }

  if (type === MULTIPOINT) return { geometry: multiPointOf(view, withZ), skipped: 0 }

  return multiOf(view, type, withZ)
}
