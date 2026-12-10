import type { LocalFrame, LocalPoint } from '../localFrame.js'

/** Edge keys of `refineTriangles`: smaller × 2^26 + larger. */
const EDGE_KEY_BASE = 2 ** 26

type Triangle = [number, number, number]

/** The triangles to refine: `indices` in threes into `positions` (longitude, latitude, altitude) and their `local` points. */
export interface RefinableMesh {
  positions: Array<[number, number, number]>
  local: LocalPoint[]
  indices: readonly number[]
}

interface LongestEdge {
  corner: number
  length: number
  edge: number
}

const edgeKey = (first: number, second: number): number => (first < second ? first * EDGE_KEY_BASE + second : second * EDGE_KEY_BASE + first)

const edgeLengthSquared = (local: readonly LocalPoint[], first: number, second: number): number => {
  return (local[first]![0] - local[second]![0]) ** 2 + (local[first]![1] - local[second]![1]) ** 2
}

const longestEdgeSquared = (local: readonly LocalPoint[], indices: readonly number[]): number => {
  let longestSquared = 0

  for (let index = 0; index + 2 < indices.length; index += 3) {
    longestSquared = Math.max(
      longestSquared,
      edgeLengthSquared(local, indices[index]!, indices[index + 1]!),
      edgeLengthSquared(local, indices[index + 1]!, indices[index + 2]!),
      edgeLengthSquared(local, indices[index + 2]!, indices[index]!),
    )
  }

  return longestSquared
}

/** The working state of one `refineTriangles` call: triangles by id, and the triangles on each edge. */
class Refinement {
  protected readonly triangles: Array<Triangle | null> = []
  protected readonly edgeTriangles = new Map<number, number[]>()
  protected readonly work: number[] = []

  constructor(
    protected readonly positions: Array<[number, number, number]>,
    protected readonly local: LocalPoint[],
    protected readonly frame: LocalFrame,
    protected readonly limit: number,
  ) {}

  add(triangle: Triangle): number {
    const id = this.triangles.push(triangle) - 1

    for (let corner = 0; corner < 3; corner++) {
      const edge = edgeKey(triangle[corner]!, triangle[(corner + 1) % 3]!)
      const list = this.edgeTriangles.get(edge)

      if (list === undefined) this.edgeTriangles.set(edge, [id])
      else list.push(id)
    }

    return id
  }

  protected remove(id: number): void {
    const triangle = this.triangles[id]!

    this.triangles[id] = null
    for (let corner = 0; corner < 3; corner++) {
      const edge = edgeKey(triangle[corner]!, triangle[(corner + 1) % 3]!)
      const list = this.edgeTriangles.get(edge)!

      list.splice(list.indexOf(id), 1)
      if (list.length === 0) this.edgeTriangles.delete(edge)
    }
  }

  /** The longest edge, as the corner it starts from; ties go to the smaller key, so every triangle agrees on one order. */
  protected longest(triangle: Triangle): LongestEdge {
    let best = { corner: 0, length: -1, edge: Infinity }

    for (let corner = 0; corner < 3; corner++) {
      const first = triangle[corner]!
      const second = triangle[(corner + 1) % 3]!
      const length = edgeLengthSquared(this.local, first, second)
      const edge = edgeKey(first, second)

      if (length > best.length || (length === best.length && edge < best.edge)) best = { corner, length, edge }
    }

    return best
  }

  protected split(edge: number, first: number, second: number): void {
    const [from, to] = [this.positions[first]!, this.positions[second]!]
    const middle: [number, number, number] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2]
    const vertex = this.positions.push(middle) - 1

    this.local.push(this.frame.toLocal(...middle))
    for (const id of [...(this.edgeTriangles.get(edge) ?? [])]) {
      const triangle = this.triangles[id]!
      // Turned so the split edge runs from corner 0 to corner 1: (start, end, apex) becomes (start, middle, apex) and (middle, end, apex).
      const corner = triangle.findIndex((vertexIndex, index) => edgeKey(vertexIndex, triangle[(index + 1) % 3]!) === edge)
      const start = triangle[corner]!
      const end = triangle[(corner + 1) % 3]!
      const apex = triangle[(corner + 2) % 3]!

      this.remove(id)
      this.work.push(this.add([start, vertex, apex]), this.add([vertex, end, apex]))
    }
  }

  /** One step of walking from a triangle to the neighbours that must be refined first. */
  protected advance(path: number[]): void {
    const id = path.at(-1)!
    const triangle = this.triangles[id]

    if (triangle === null || triangle === undefined) {
      path.pop()

      return
    }

    const edge = this.longest(triangle)

    if (edge.length <= this.limit) {
      path.pop()

      return
    }

    // The neighbour across the longest edge must share it as its own longest edge, or be refined first.
    const neighbour = this.edgeTriangles.get(edge.edge)!.find(other => other !== id)

    if (neighbour !== undefined && this.longest(this.triangles[neighbour]!).edge !== edge.edge) {
      path.push(neighbour)

      return
    }

    this.split(edge.edge, triangle[edge.corner]!, triangle[(edge.corner + 1) % 3]!)
    path.pop()
  }

  run(indices: readonly number[]): number[] {
    for (let index = 0; index + 2 < indices.length; index += 3) this.work.push(this.add([indices[index]!, indices[index + 1]!, indices[index + 2]!]))

    while (this.work.length > 0) {
      const path = [this.work.pop()!]

      while (path.length > 0) this.advance(path)
    }

    const result: number[] = []

    for (const triangle of this.triangles) if (triangle !== null) result.push(...triangle)

    return result
  }
}

/**
 * Splits triangles until no edge is longer than `maximumEdgeMeters` (measured level in the frame), by conforming
 * longest-edge bisection: an edge is always split in both triangles that share it, so the surface never cracks. New
 * vertices are appended to `positions` (geographic, at the middle of the edge) and `local` (in the frame, on the curve
 * of the Earth). Keeps each triangle's winding. Returns the triangles' vertex indices.
 *
 * @example
 * ```ts
 * import { LocalFrame } from '@earthkit/draw/geometry'
 * import { refineTriangles } from '@earthkit/draw'
 * const frame = new LocalFrame(6.14, 46.2, 0)
 * const positions: Array<[number, number, number]> = [[6.14, 46.2, 0], [6.15, 46.2, 0], [6.14, 46.21, 0]]
 * const local = positions.map(position => frame.toLocal(...position))
 * const indices = refineTriangles({ positions, local, indices: [0, 1, 2] }, 200, frame)
 * ```
 */
export const refineTriangles = (mesh: RefinableMesh, maximumEdgeMeters: number, frame: LocalFrame): number[] => {
  const { positions, local, indices } = mesh
  const limit = maximumEdgeMeters * maximumEdgeMeters

  // Nothing to split: the common case, once edges are split and inner points added before triangulating.
  if (longestEdgeSquared(local, indices) <= limit) return indices.slice(0, indices.length - (indices.length % 3))

  return new Refinement(positions, local, frame, limit).run(indices)
}
