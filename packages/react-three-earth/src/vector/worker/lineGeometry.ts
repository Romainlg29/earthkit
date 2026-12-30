// Line and polygon geometry the shape builder strokes and fills: dashes, subdivisions, normals, distances.
import type { LineStyle, Point } from './ShapeBuilder.js'

/** Writes a polygon's rings (those of 3 points or more) as earcut reads them: flat coordinates, hole starts. */
export const flattenPolygon = (polygon: readonly (readonly Point[])[], coordinates: number[], holes: number[]): void => {
  for (const ring of polygon) {
    if (ring.length < 3) continue

    if (coordinates.length > 0) holes.push(coordinates.length / 2)

    for (const point of ring) coordinates.push(point.x, point.y)
  }
}

/** The length of a segment. Not `Math.hypot`, which V8 runs ten times slower: this runs for every segment of a tile, several times. */
export const segmentLength = (from: Point, to: Point): number => {
  const dx = to.x - from.x
  const dy = to.y - from.y

  return Math.sqrt(dx * dx + dy * dy)
}

/** Inserts points so that no segment is longer than `step` (a gradient is sampled at every point). */
export const subdivideLine = (line: readonly Point[], step: number): Point[] => {
  if (!(step > 0)) return line.slice()

  const result: Point[] = [line[0]!]

  for (let index = 1; index < line.length; index++) {
    const from = line[index - 1]!
    const to = line[index]!
    const pieces = Math.min(1024, Math.ceil(segmentLength(from, to) / step))

    for (let piece = 1; piece < pieces; piece++) result.push({ x: from.x + ((to.x - from.x) * piece) / pieces, y: from.y + ((to.y - from.y) * piece) / pieces })

    result.push(to)
  }

  return result
}

export const cumulativeDistances = (line: readonly Point[]): number[] => {
  const distances = [0]

  for (let index = 1; index < line.length; index++) {
    distances.push(distances[index - 1]! + segmentLength(line[index - 1]!, line[index]!))
  }

  return distances
}

/** Unit normals (to the right in y-down tile space) of each segment. */
export const segmentNormals = (line: readonly Point[]): Point[] => {
  const normals: Point[] = []

  for (let index = 0; index < line.length - 1; index++) normals.push(segmentNormal(line[index]!, line[index + 1]!))

  return normals
}

const segmentNormal = (from: Point, to: Point): Point => {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const length = Math.sqrt(dx * dx + dy * dy)

  return { x: -dy / length, y: dx / length }
}

export const removeDuplicatePoints = (points: readonly Point[]): Point[] => {
  const result: Point[] = []

  for (const point of points) {
    const last = result.at(-1)

    if (last === undefined || last.x !== point.x || last.y !== point.y) result.push(point)
  }

  return result
}

/** Where `splitIntoDashes` is along the pattern, and the dash it is drawing. */
interface DashWalk {
  readonly pattern: readonly number[]
  readonly dashes: Point[][]
  patternIndex: number
  /** Length left of the current dash or gap. */
  remaining: number
  on: boolean
  current: Point[]
}

/** Splits a polyline into its dashes. `pattern` alternates dash and gap lengths, in tile units. */
export const splitIntoDashes = (line: readonly Point[], pattern: readonly number[]): Point[][] => {
  const total = pattern.reduce((sum, length) => sum + length, 0)

  if (!(total > 0)) return [line.slice()]

  const walk: DashWalk = { pattern, dashes: [], patternIndex: 0, remaining: pattern[0]!, on: true, current: [line[0]!] }

  for (let index = 0; index < line.length - 1; index++) walkSegment(walk, line[index]!, line[index + 1]!)

  if (walk.on && walk.current.length >= 2) walk.dashes.push(walk.current)

  return walk.dashes
}

const walkSegment = (walk: DashWalk, from: Point, to: Point): void => {
  const length = segmentLength(from, to)
  let travelled = 0

  while (length - travelled > walk.remaining) {
    travelled += walk.remaining
    const share = travelled / length
    const point = { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share }

    if (walk.on) {
      walk.current.push(point)
      if (walk.current.length >= 2) walk.dashes.push(walk.current)
    }

    walk.current = [point]
    walk.on = !walk.on
    walk.patternIndex = (walk.patternIndex + 1) % walk.pattern.length
    walk.remaining = walk.pattern[walk.patternIndex]!
  }

  walk.remaining -= length - travelled
  if (walk.on) walk.current.push(to)
  else walk.current = [to]
}

/** The farthest a stroke's vertices go from its line, in the units of its widths: mitres and square caps included. */
export const strokeReach = ({ width, gapWidth = 0, offset = 0, cap = 'butt', join = 'miter', miterLimit = 2 }: LineStyle): number => {
  const half = gapWidth > 0 ? gapWidth / 2 + width : width / 2
  // Round and bevel joins still mitre a turn this slight
  const joins = join === 'miter' ? miterLimit : 1.05

  return (Math.abs(offset) + half) * Math.max(joins, cap === 'square' ? Math.SQRT2 : 1, 1)
}
