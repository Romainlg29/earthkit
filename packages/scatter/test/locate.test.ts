import { describe, expect, it } from 'vitest'

import { buildGrid, locate } from '../src/placementTask.js'
import { ecef } from './harness.js'

/** The patch record names its matrix `m` (src/placementTask.ts). */
const MATRIX_KEY = 'm'

describe('locate', () => {
  // Two stacked triangles over one patch: A (low) holds the point, B (100 m up) ends a hair short of it, listed after A.
  const longitude = 0.1
  const latitude = 0.7
  const size = 1e-4
  const miss = 1e-10
  const corners = [
    // A: holds the point.
    [longitude - size, latitude - size, 0],
    [longitude + size, latitude - size, 0],
    [longitude, latitude + size, 0],
    // B: its near edge is `miss` east of the point.
    [longitude + miss, latitude - size, 100],
    [longitude + miss, latitude + size, 100],
    [longitude + miss + 2 * size, latitude, 100],
  ] as const
  const center = ecef(longitude, latitude, 0)
  const positions = new Float32Array(corners.flatMap(([corner, other, height]) => ecef(corner, other, height).sub(center).toArray()))
  const index = new Uint32Array([0, 1, 2, 3, 4, 5])
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, center.x, center.y, center.z, 1]

  it('keeps the weights of the triangle it found when a higher one just misses the point', () => {
    const grid = buildGrid(positions, index, matrix, longitude - size, longitude + 3 * size)!
    const vertices = [0, 0, 0]
    const weights = [0, 0, 0]

    expect(locate(grid, index, longitude, latitude, vertices, weights, { positions, [MATRIX_KEY]: matrix })).toBe(true)
    expect(vertices).toEqual([0, 1, 2])
    // The weights belong to the vertices: they put the point back where it was.
    const at = (values: Float64Array) => weights[0]! * values[vertices[0]!]! + weights[1]! * values[vertices[1]!]! + weights[2]! * values[vertices[2]!]!

    expect(at(grid.longitudes)).toBeCloseTo(longitude, 12)
    expect(at(grid.latitudes)).toBeCloseTo(latitude, 12)
    expect(Math.min(...weights)).toBeGreaterThanOrEqual(0)
  })

  it('takes the topmost of the triangles that hold the point', () => {
    const covered = new Uint32Array([0, 1, 2, 3, 4, 5])
    const raised = positions.slice()
    // Move B's near edge west of the point, so both hold it.
    const shifted = [3, 4].flatMap(vertex =>
      ecef(longitude - miss * 1e3, corners[vertex]![1], 100)
        .sub(center)
        .toArray(),
    )

    raised.set(shifted, 9)
    const grid = buildGrid(raised, covered, matrix, longitude - size, longitude + 3 * size)!
    const vertices = [0, 0, 0]
    const weights = [0, 0, 0]

    expect(locate(grid, covered, longitude, latitude, vertices, weights, { positions: raised, [MATRIX_KEY]: matrix })).toBe(true)
    expect(vertices).toEqual([3, 4, 5])
  })
})
