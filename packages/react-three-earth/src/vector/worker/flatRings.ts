// Rings held as flat numbers, as a cut tile keeps them: no object per point or ring.
import type { Point } from './shapeStyles.js'

/** x, y per point. */
export type FlatCoordinates = Int16Array | Int32Array | Float64Array

/** Some consecutive rings of a tile. */
export interface FlatRings {
  coordinates: FlatCoordinates
  /** Per ring of the tile, the end of its values in `coordinates`. */
  ringEnds: Uint32Array
  /** The first of these rings, and the one after the last. */
  first: number
  end: number
}

/** A feature's shape: rings of points, or the same as flat numbers. */
export type ShapeGeometry = Point[][] | FlatRings

export const isFlat = (geometry: ShapeGeometry): geometry is FlatRings => !Array.isArray(geometry)

/** Where a ring's values start in `coordinates`. @hot */
export const ringStart = (ringEnds: Uint32Array, ring: number): number => (ring === 0 ? 0 : ringEnds[ring - 1]!)

/** What `RingMover` holds between shapes, at most: 1 MiB. */
const MOST_VALUES_KEPT = 131_072

/** Moved rings, in arrays reused by the next call: the answer is valid until then. */
export class RingMover {
  protected readonly moved: FlatRings & { coordinates: Float64Array } = { coordinates: new Float64Array(256), ringEnds: new Uint32Array(16), first: 0, end: 0 }

  /** @hot */
  move({ coordinates, ringEnds, first, end }: FlatRings, right: number, down: number): FlatRings {
    const { moved } = this
    const start = ringStart(ringEnds, first)
    const length = end === first ? 0 : ringEnds[end - 1]! - start

    if (moved.coordinates.length < length) moved.coordinates = new Float64Array(length * 2)
    // One huge shape does not hold its memory past the next one
    else if (moved.coordinates.length > MOST_VALUES_KEPT && length * 2 <= MOST_VALUES_KEPT) moved.coordinates = new Float64Array(MOST_VALUES_KEPT)

    if (moved.ringEnds.length < end - first) moved.ringEnds = new Uint32Array((end - first) * 2)

    const target = moved.coordinates

    for (let at = 0; at < length; at += 2) {
      target[at] = coordinates[start + at]! + right
      target[at + 1] = coordinates[start + at + 1]! + down
    }

    for (let ring = first; ring < end; ring++) moved.ringEnds[ring - first] = ringEnds[ring]! - start

    moved.end = end - first

    return moved
  }
}

/** A ring as points. */
export const ringPoints = ({ coordinates, ringEnds }: FlatRings, ring: number): Point[] => {
  const start = ringStart(ringEnds, ring)
  const points = new Array<Point>((ringEnds[ring]! - start) / 2)

  for (let i = 0; i < points.length; i++) points[i] = { x: coordinates[start + i * 2]!, y: coordinates[start + i * 2 + 1]! }

  return points
}

/** The rings as points, whichever way the shape is held. */
export const pointsOf = (geometry: ShapeGeometry): Point[][] => {
  if (!isFlat(geometry)) return geometry

  const rings = new Array<Point[]>(geometry.end - geometry.first)

  for (let index = 0; index < rings.length; index++) rings[index] = ringPoints(geometry, geometry.first + index)

  return rings
}

/**
 * Twice a ring's area, signed by its winding: `classifyRings`'s measure, which tells outer rings from holes.
 * @hot
 */
const signedRingArea = (coordinates: FlatCoordinates, start: number, end: number): number => {
  let sum = 0
  let previous = end - 2

  for (let at = start; at < end; at += 2) {
    sum += (coordinates[previous]! - coordinates[at]!) * (coordinates[at + 1]! + coordinates[previous + 1]!)
    previous = at
  }

  return sum
}

/**
 * Answers each polygon of the rings as earcut reads it: its coordinates, and the point each hole starts at. An outer
 * ring takes the holes after it, told apart by their winding as `classifyRings` does.
 */
export const forEachPolygon = (
  { coordinates, ringEnds, first, end }: FlatRings,
  answer: (polygon: readonly number[], holes: readonly number[]) => void,
): void => {
  const isAlone = end - first === 1
  let polygon: number[] = []
  let holes: number[] = []
  let outerSign = 0

  for (let ring = first; ring < end; ring++) {
    const start = ringStart(ringEnds, ring)
    const ringEnd = ringEnds[ring]!
    const sign = isAlone ? 1 : Math.sign(signedRingArea(coordinates, start, ringEnd))

    if (sign === 0) continue

    outerSign ||= sign
    if (polygon.length > 0) {
      if (sign === outerSign) {
        answer(polygon, holes)
        polygon = []
        holes = []
      } else holes.push(polygon.length / 2)
    }

    for (let at = start; at < ringEnd; at++) polygon.push(coordinates[at]!)
  }

  if (polygon.length > 0) answer(polygon, holes)
}
