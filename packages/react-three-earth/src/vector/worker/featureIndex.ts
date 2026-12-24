/**
 * Hit-testing for `queryRenderedFeatures`: which features of a vector tile a point or polygon touches, as drawn.
 * Worker-safe: no three.js. Coordinates are tile units (0 to `TILE_EXTENT` across the tile, y down).
 */
import { classifyRings } from '@maplibre/maplibre-gl-style-spec'

import type { Box } from './labels.js'
import type { Point } from './ShapeBuilder.js'
import type { VectorTileLayerLike, VectorTileLike } from './tileProviders.js'
import type { CompiledStyleLayer, StyleEvaluation, StyleFeature } from './styleLayers.js'
import { TILE_EXTENT, type FeatureState } from './types.js'

/** Grid cells per side of a tile's feature index. */
const GRID_SIZE = 16
/** Features in a tile's buffer lie outside 0 to `TILE_EXTENT`: the grid covers the buffer too. */
const GRID_MARGIN = TILE_EXTENT / 8
const CELL_SIZE = (TILE_EXTENT + 2 * GRID_MARGIN) / GRID_SIZE

/**
 * Line and circle candidates are looked up this far around the query, in map pixels: a half width or radius
 * larger than this (data-driven, so not known before the feature is read) can be missed near its edge.
 */
export const MAXIMUM_QUERY_RADIUS_PIXELS = 128

/** The query: one point, or a polygon ring (not closed), in tile units. */
export type QueryGeometry = readonly Point[]

/**
 * Feature bounding boxes of one source layer, bucketed in a grid, so a query reads only the features near it.
 * Built once per tile and source layer on first query, from `feature.bbox()` (no point arrays allocated).
 */
export class TileFeatureIndex {
  protected readonly cells: number[][] = Array.from({ length: GRID_SIZE * GRID_SIZE }, () => [])
  protected readonly marks: Uint32Array
  protected queryCount = 0
  /** Scratch: the cells a rectangle covers, from `setCellRange`. */
  protected readonly range = { fromColumn: 0, toColumn: 0, fromRow: 0, toRow: 0 }

  constructor(layer: VectorTileLayerLike) {
    const factor = TILE_EXTENT / layer.extent

    this.marks = new Uint32Array(layer.length)
    for (let index = 0; index < layer.length; index++) {
      const [minimumX = 0, minimumY = 0, maximumX = 0, maximumY = 0] = layer.feature(index).bbox()
      const { range } = this

      this.setCellRange(minimumX * factor, minimumY * factor, maximumX * factor, maximumY * factor)
      for (let row = range.fromRow; row <= range.toRow; row++) {
        for (let column = range.fromColumn; column <= range.toColumn; column++) this.cells[row * GRID_SIZE + column]!.push(index)
      }
    }
  }

  /** Indices of the features whose boxes may touch the rectangle, highest index (drawn last, on top) first. */
  query(minimumX: number, minimumY: number, maximumX: number, maximumY: number): number[] {
    const found: number[] = []
    const mark = ++this.queryCount
    const { range } = this

    this.setCellRange(minimumX, minimumY, maximumX, maximumY)
    for (let row = range.fromRow; row <= range.toRow; row++) {
      for (let column = range.fromColumn; column <= range.toColumn; column++) this.collect(this.cells[row * GRID_SIZE + column]!, mark, found)
    }

    return found.sort((left, right) => right - left)
  }

  /** Adds the cell's features not found yet by the query `mark`. */
  protected collect(cell: readonly number[], mark: number, found: number[]): void {
    for (const index of cell) {
      if (this.marks[index] === mark) continue

      this.marks[index] = mark
      found.push(index)
    }
  }

  protected setCellRange(minimumX: number, minimumY: number, maximumX: number, maximumY: number): void {
    this.range.fromColumn = cellOf(minimumX)
    this.range.toColumn = cellOf(maximumX)
    this.range.fromRow = cellOf(minimumY)
    this.range.toRow = cellOf(maximumY)
  }
}

const cellOf = (value: number): number => Math.min(GRID_SIZE - 1, Math.max(0, Math.floor((value + GRID_MARGIN) / CELL_SIZE)))

/** Feature indices by tile, kept as long as the worker keeps the decoded tile. */
const indices = new WeakMap<VectorTileLike, Map<string, TileFeatureIndex>>()

/** The feature index of a tile's source layer, built on first use. */
export const getTileFeatureIndex = (tile: VectorTileLike, sourceLayer: string): TileFeatureIndex | null => {
  const layer = tile.layers[sourceLayer]

  if (layer === undefined) return null

  let byLayer = indices.get(tile)

  if (byLayer === undefined) indices.set(tile, (byLayer = new Map<string, TileFeatureIndex>()))

  let index = byLayer.get(sourceLayer)

  if (index === undefined) byLayer.set(sourceLayer, (index = new TileFeatureIndex(layer)))

  return index
}

/** What a hit test knows about the feature and the tile it is drawn in. */
export interface HitTestInput {
  layer: CompiledStyleLayer
  feature: StyleFeature
  state: FeatureState
  /** MVT geometry type: 1 point, 2 line, 3 polygon. */
  type: number
  /** In tile units. */
  geometry: Point[][]
  query: QueryGeometry
  zoom: number
  unitsPerPixel: number
  toleranceUnits: number
}

const hitTestFill = ({ type, geometry, query, toleranceUnits }: HitTestInput): boolean => {
  if (type !== 3) return false

  return polygonIntersectsRings(query, geometry, toleranceUnits)
}

const hitTestLine = ({ layer, feature, state, type, geometry, query, zoom, unitsPerPixel, toleranceUnits }: HitTestInput): boolean => {
  if (type !== 2 && type !== 3) return false

  const evaluation: StyleEvaluation = { zoom, feature, featureState: state }
  const width = layer.evaluate<number>('paint', 'line-width', evaluation)

  if (width <= 0) return false

  const gap = layer.evaluate<number>('paint', 'line-gap-width', evaluation)
  // Hairlines draw one pixel wide (see `addShape`); a gap line is its two sides and the gap between them.
  const drawnWidth = Math.max(width, 1)
  const halfWidthPixels = gap > 0 ? gap / 2 + drawnWidth : drawnWidth / 2
  const offsetPixels = layer.evaluate<number>('paint', 'line-offset', evaluation)
  const lines = offsetPixels === 0 ? geometry : geometry.map(line => offsetLine(line, offsetPixels * unitsPerPixel))

  return polygonIntersectsBufferedLines(query, lines, halfWidthPixels * unitsPerPixel + toleranceUnits)
}

const hitTestCircle = ({ layer, feature, state, type, geometry, query, zoom, unitsPerPixel, toleranceUnits }: HitTestInput): boolean => {
  if (type !== 1) return false

  const evaluation: StyleEvaluation = { zoom, feature, featureState: state }
  const radius = layer.evaluate<number>('paint', 'circle-radius', evaluation)
  const stroke = layer.evaluate<number>('paint', 'circle-stroke-width', evaluation)
  const reach = (radius + Math.max(stroke, 0)) * unitsPerPixel + toleranceUnits

  for (const ring of geometry) for (const point of ring) if (polygonIntersectsBufferedPoint(query, point, reach)) return true

  return false
}

/** Whether the query touches a placed label: any of its boxes, widened by the tolerance. */
export const polygonIntersectsBoxes = (query: QueryGeometry, boxes: readonly Box[], toleranceUnits: number): boolean => {
  for (const box of boxes) {
    const minimumX = box.minimumX - toleranceUnits
    const minimumY = box.minimumY - toleranceUnits
    const maximumX = box.maximumX + toleranceUnits
    const maximumY = box.maximumY + toleranceUnits
    const ring = [
      { x: minimumX, y: minimumY },
      { x: maximumX, y: minimumY },
      { x: maximumX, y: maximumY },
      { x: minimumX, y: maximumY },
    ]

    if (polygonsIntersect(query, ring)) return true
  }

  return false
}

/**
 * Whether the query touches polygons given as MVT rings (outer rings and holes): a query point inside (even-odd,
 * so holes are holes), a ring vertex inside the query polygon, crossing edges, or an edge within the tolerance.
 */
export const polygonIntersectsRings = (query: QueryGeometry, rings: readonly Point[][], toleranceUnits = 0): boolean => {
  for (const polygon of classifyRings(rings as never, 0) as unknown as Point[][][]) {
    if (query.some(point => pointInRings(point, polygon))) return true

    for (const ring of polygon) {
      if (query.length >= 3 && ring.some(point => pointInRing(point, query))) return true

      if (lineIntersectsQuery(ring, query, toleranceUnits, true)) return true
    }
  }

  return false
}

/** Whether the query touches lines widened by `radius` on each side. */
export const polygonIntersectsBufferedLines = (query: QueryGeometry, lines: readonly Point[][], radius: number): boolean => {
  for (const line of lines) {
    if (query.length >= 3 && line.some(point => pointInRing(point, query))) return true

    if (lineIntersectsQuery(line, query, radius, false)) return true
  }

  return false
}

/** Whether the query touches a disc. */
export const polygonIntersectsBufferedPoint = (query: QueryGeometry, point: Point, radius: number): boolean => {
  if (query.length >= 3 && pointInRing(point, query)) return true

  const radiusSquared = radius * radius

  if (query.length === 1) return distanceSquared(point, query[0]!) <= radiusSquared

  for (let index = 0; index < query.length; index++) {
    if (pointToSegmentDistanceSquared(point, query[index]!, query[(index + 1) % query.length]!) <= radiusSquared) return true
  }

  return false
}

/** Two polygons (or a point and a polygon) overlap. */
const polygonsIntersect = (first: QueryGeometry, second: readonly Point[]): boolean => {
  if (first.some(point => second.length >= 3 && pointInRing(point, second))) return true

  if (first.length >= 3 && second.some(point => pointInRing(point, first))) return true

  return lineIntersectsQuery(second, first, 0, true)
}

/** Whether a line (closed when `closed`) comes within `radius` of the query: its point, or its polygon's edges. */
const lineIntersectsQuery = (line: readonly Point[], query: QueryGeometry, radius: number, closed: boolean): boolean => {
  const segments = closed ? line.length : line.length - 1

  if (line.length === 1) return polygonIntersectsBufferedPoint(query, line[0]!, radius)

  for (let index = 0; index < segments; index++) {
    if (segmentIntersectsQuery(line[index]!, line[(index + 1) % line.length]!, query, radius)) return true
  }

  return false
}

/** Whether a segment comes within `radius` of the query: its point, or its polygon's edges. */
const segmentIntersectsQuery = (start: Point, end: Point, query: QueryGeometry, radius: number): boolean => {
  const radiusSquared = radius * radius

  if (query.length === 1) return pointToSegmentDistanceSquared(query[0]!, start, end) <= radiusSquared

  for (let edge = 0; edge < query.length; edge++) {
    const edgeStart = query[edge]!
    const edgeEnd = query[(edge + 1) % query.length]!

    if (segmentsIntersect(start, end, edgeStart, edgeEnd)) return true

    if (radius > 0 && segmentToSegmentDistanceSquared(start, end, edgeStart, edgeEnd) <= radiusSquared) return true
  }

  return false
}

/** Even-odd test over every ring of a polygon, so a point in a hole is outside. */
const pointInRings = (point: Point, rings: readonly Point[][]): boolean => {
  let inside = false

  for (const ring of rings) if (pointInRing(point, ring)) inside = !inside

  return inside
}

const pointInRing = (point: Point, ring: readonly Point[]): boolean => {
  let inside = false

  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const current = ring[index]!
    const before = ring[previous]!

    if (current.y > point.y !== before.y > point.y && point.x < ((before.x - current.x) * (point.y - current.y)) / (before.y - current.y) + current.x) {
      inside = !inside
    }
  }

  return inside
}

const distanceSquared = (first: Point, second: Point): number => {
  return (first.x - second.x) ** 2 + (first.y - second.y) ** 2
}

const pointToSegmentDistanceSquared = (point: Point, start: Point, end: Point): number => {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lengthSquared = dx * dx + dy * dy
  const parameter = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared))

  return (point.x - start.x - parameter * dx) ** 2 + (point.y - start.y - parameter * dy) ** 2
}

const segmentToSegmentDistanceSquared = (start: Point, end: Point, otherStart: Point, otherEnd: Point): number => {
  if (segmentsIntersect(start, end, otherStart, otherEnd)) return 0

  return Math.min(
    pointToSegmentDistanceSquared(start, otherStart, otherEnd),
    pointToSegmentDistanceSquared(end, otherStart, otherEnd),
    pointToSegmentDistanceSquared(otherStart, start, end),
    pointToSegmentDistanceSquared(otherEnd, start, end),
  )
}

const cross = (origin: Point, first: Point, second: Point): number => {
  return (first.x - origin.x) * (second.y - origin.y) - (first.y - origin.y) * (second.x - origin.x)
}

/** Whether two cross products have strictly opposite signs: the points lie on either side of the line. */
const opposite = (first: number, second: number): boolean => (first > 0 && second < 0) || (first < 0 && second > 0)

/** Whether `point`, known to be on the line through the segment, lies within it. */
const onSegment = (start: Point, end: Point, point: Point): boolean =>
  Math.min(start.x, end.x) <= point.x && point.x <= Math.max(start.x, end.x) && Math.min(start.y, end.y) <= point.y && point.y <= Math.max(start.y, end.y)

const segmentsIntersect = (start: Point, end: Point, otherStart: Point, otherEnd: Point): boolean => {
  const startSide = cross(otherStart, otherEnd, start)
  const endSide = cross(otherStart, otherEnd, end)
  const otherStartSide = cross(start, end, otherStart)
  const otherEndSide = cross(start, end, otherEnd)

  if (opposite(startSide, endSide) && opposite(otherStartSide, otherEndSide)) return true

  return (
    (startSide === 0 && onSegment(otherStart, otherEnd, start)) ||
    (endSide === 0 && onSegment(otherStart, otherEnd, end)) ||
    (otherStartSide === 0 && onSegment(start, end, otherStart)) ||
    (otherEndSide === 0 && onSegment(start, end, otherEnd))
  )
}

/** The unit normal to the right of the direction from `from` to `to`, with y down. */
const rightNormal = (from: Point, to: Point): Point => {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const length = Math.sqrt(dx * dx + dy * dy) || 1

  return { x: -dy / length, y: dx / length }
}

/**
 * The line shifted sideways by `offset` (positive: to the right of its direction, as `line-offset`), with mitred
 * corners, as MapLibre's query code does.
 */
export const offsetLine = (line: readonly Point[], offset: number): Point[] => {
  const result: Point[] = []

  for (let index = 0; index < line.length; index++) {
    const point = line[index]!
    const previous = line[index - 1]
    const next = line[index + 1]
    const before = previous === undefined ? null : rightNormal(previous, point)
    const after = next === undefined ? null : rightNormal(point, next)
    let x = (before?.x ?? 0) + (after?.x ?? 0)
    let y = (before?.y ?? 0) + (after?.y ?? 0)
    const length = Math.sqrt(x * x + y * y)

    if (length === 0) {
      result.push({ ...point })
      continue
    }

    x /= length
    y /= length
    // Mitre: the offset along the averaged normal that keeps both sides `offset` away.
    const cosine = before === null || after === null ? 1 : Math.max(0.1, x * before.x + y * before.y)

    result.push({ x: point.x + (x * offset) / cosine, y: point.y + (y * offset) / cosine })
  }

  return result
}

/**
 * Clips a query polygon to the tile square (Sutherland–Hodgman): a tile draws nothing outside it, so its buffer
 * features must not answer for what a neighbour draws. A point is kept or dropped (edges belong to the tile right
 * and below).
 */
export const clipQueryToTile = (query: QueryGeometry): Point[] => {
  if (query.length === 1) {
    const [point] = query

    // Half-open, so a point on an edge belongs to one tile only
    return point!.x >= 0 && point!.x < TILE_EXTENT && point!.y >= 0 && point!.y < TILE_EXTENT ? [point!] : []
  }

  let output: Point[] = [...query]
  const edges: Array<[(point: Point) => boolean, (from: Point, to: Point) => Point]> = [
    [point => point.x >= 0, (from, to) => ({ x: 0, y: from.y + ((to.y - from.y) * (0 - from.x)) / (to.x - from.x) })],
    [point => point.x <= TILE_EXTENT, (from, to) => ({ x: TILE_EXTENT, y: from.y + ((to.y - from.y) * (TILE_EXTENT - from.x)) / (to.x - from.x) })],
    [point => point.y >= 0, (from, to) => ({ x: from.x + ((to.x - from.x) * (0 - from.y)) / (to.y - from.y), y: 0 })],
    [point => point.y <= TILE_EXTENT, (from, to) => ({ x: from.x + ((to.x - from.x) * (TILE_EXTENT - from.y)) / (to.y - from.y), y: TILE_EXTENT })],
  ]

  for (const [inside, intersect] of edges) {
    output = clipToEdge(output, inside, intersect)
    if (output.length === 0) return []
  }

  return output
}

/** One Sutherland–Hodgman step: the polygon on the inside of one edge. */
const clipToEdge = (input: readonly Point[], inside: (point: Point) => boolean, intersect: (from: Point, to: Point) => Point): Point[] => {
  const output: Point[] = []

  for (let index = 0; index < input.length; index++) {
    const current = input[index]!
    const previous = input[(index + input.length - 1) % input.length]!

    if (inside(current)) {
      if (!inside(previous)) output.push(intersect(previous, current))

      output.push(current)
    } else if (inside(previous)) output.push(intersect(previous, current))
  }

  return output
}

/** The query's bounding box, widened by `margin`. */
export const queryBounds = (query: QueryGeometry, margin: number): [number, number, number, number] => {
  let minimumX = Infinity
  let minimumY = Infinity
  let maximumX = -Infinity
  let maximumY = -Infinity

  for (const { x, y } of query) {
    minimumX = Math.min(minimumX, x)
    minimumY = Math.min(minimumY, y)
    maximumX = Math.max(maximumX, x)
    maximumY = Math.max(maximumY, y)
  }

  return [minimumX - margin, minimumY - margin, maximumX + margin, maximumY + margin]
}

/**
 * Hit tests by style layer type: whether the feature, as that layer draws it, touches the query. A registry rather
 * than a `switch`, so custom layer types can add theirs. Only the layer types listed here can be queried.
 */
export const featureHitTesters = new Map<string, (input: HitTestInput) => boolean>([
  ['fill', hitTestFill],
  ['fill-extrusion', hitTestFill],
  ['line', hitTestLine],
  ['circle', hitTestCircle],
])
