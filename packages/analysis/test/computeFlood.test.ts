import { describe, expect, it } from 'vitest'

import { floodSteps } from '../src/computeFlood.js'
import { computeFlood, ElevationGrid, type AnalysisBounds, type FloodSource } from '../src/index.js'

const terrain = (rows: number[][], bounds: AnalysisBounds = [0, 0, 1, 1]): ElevationGrid => {
  const grid = new ElevationGrid({ bounds, columns: rows[0]!.length, rows: rows.length })

  grid.heights.set(rows.flat())

  return grid
}

const sourceAt = (grid: ElevationGrid, column: number, row: number): FloodSource => ({ position: [grid.longitudeAt(column), grid.latitudeAt(row)] })

describe('computeFlood', () => {
  it('uses the lowest pass into a basin and stays dry there at the spill height', () => {
    const grid = terrain([
      [2, 8, 0],
      [3, 5, 1],
      [2, 7, 0],
    ])
    const flood = computeFlood(grid, { sources: [sourceAt(grid, 0, 0)] })

    expect([...flood.connectingHeightsMeters]).toEqual([2, 8, 5, 3, 5, 5, 3, 7, 5])
    expect(flood.atLevel(2)).toMatchObject({ areaSquareMeters: 0, volumeCubicMeters: 0, reachesEdge: false })

    const corner = flood.atLevel(2.5)
    const quarterCell = (grid.cellMeters(0) * grid.rowMeters(0)) / 4

    expect(corner.areaSquareMeters).toBeCloseTo(quarterCell)
    expect(corner.volumeCubicMeters).toBeCloseTo(0.5 * quarterCell)
    expect(corner).toMatchObject({ reachesEdge: true, reachesUnknown: false })

    expect([...flood.atLevel(5).depthsMeters]).toEqual([3, 0, 0, 2, 0, 0, 3, 0, 0])
    expect(flood.atLevel(5.01).depthsMeters[2]).toBeCloseTo(5.01)
  })

  it('keeps the ground it searched and clears a reused depth array when the water falls', () => {
    const grid = terrain([
      [-3, 1],
      [Number.NaN, -4],
    ])
    const flood = computeFlood(grid, { sources: [sourceAt(grid, 0, 0)] })

    grid.heights.fill(70)
    const depths = flood.atLevel(2).depthsMeters

    expect([...depths]).toEqual([5, 1, Number.NaN, 6])
    expect(flood.atLevel(-1, depths).depthsMeters).toBe(depths)
    expect([...depths]).toEqual([2, 0, Number.NaN, 0])
    expect(flood.sources).toEqual([{ groundHeightMeters: -3 }])
    expect(() => flood.atLevel(1, new Float32Array(2))).toThrow(/length 4/)
    expect(() => flood.atLevel(1, flood.connectingHeightsMeters.subarray())).toThrow(/separate/)
    expect(() => flood.atLevel(Number.NaN)).toThrow(/finite/)
  })

  it('cannot cross a diagonal dike or wrap across the end of a row', () => {
    const grid = terrain([
      [6, 0, 0],
      [0, 6, 0],
      [0, 0, 6],
    ])
    const flood = computeFlood(grid, { sources: [sourceAt(grid, 2, 0)] })

    expect([...flood.atLevel(4).depthsMeters]).toEqual([0, 4, 4, 0, 0, 4, 0, 0, 0])
  })

  it('starts on both sides of a ridge, each at its own ground height', () => {
    const grid = terrain([
      [1, 8, 3],
      [0, 8, 0],
    ])
    const east = sourceAt(grid, 2, 0)
    const flood = computeFlood(grid, { sources: [east, sourceAt(grid, 0, 0), east] })

    expect(flood.sources.map(source => source.groundHeightMeters)).toEqual([3, 1, 3])
    expect([...flood.atLevel(2).depthsMeters]).toEqual([1, 0, 0, 2, 0, 0])
    expect([...flood.atLevel(4).depthsMeters]).toEqual([3, 0, 1, 4, 0, 4])
  })
})

describe('computeFlood search', () => {
  it('matches a fresh flood fill at each water level on uneven ground', () => {
    let seed = 7
    const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647
    const grid = new ElevationGrid({ columns: 31, rows: 25, bounds: [0, 0, 1, 1] }).sample(() => Math.floor(random() * 20))
    const startColumn = 15
    const startRow = 12

    grid.heights[startRow * grid.columns + startColumn] = 0

    const flood = computeFlood(grid, { sources: [sourceAt(grid, startColumn, startRow)] })

    for (const level of [3, 8, 11, 12, 13, 16, 20]) {
      const depths = new Float32Array(grid.heights.length)
      const pending: [number, number][] = [[startColumn, startRow]]

      while (pending.length > 0) {
        const [column, row] = pending.pop()!

        if (column < 0 || column >= grid.columns || row < 0 || row >= grid.rows) continue

        const index = row * grid.columns + column
        const height = grid.heights[index]!

        if (depths[index]! > 0 || height >= level) continue

        depths[index] = level - height
        pending.push([column - 1, row], [column + 1, row], [column, row - 1], [column, row + 1])
      }

      expect(flood.atLevel(level).depthsMeters).toEqual(depths)
    }
  })

  it.each([
    { side: 'north', index: 1 },
    { side: 'west', index: 3 },
    { side: 'east', index: 5 },
    { side: 'south', index: 7 },
  ])('reports water reaching just the $side edge', ({ index }) => {
    const grid = new ElevationGrid({ columns: 3, rows: 3, bounds: [0, 0, 1, 1] }).sample(() => 2)

    grid.heights[4] = 0
    grid.heights[index] = 1

    const flood = computeFlood(grid, { sources: [sourceAt(grid, 1, 1)] })

    expect(flood.atLevel(1).reachesEdge).toBe(false)
    expect(flood.atLevel(2).reachesEdge).toBe(true)
  })

  it('can pause setup even when only the source is reachable, keeping the initial heights and source', () => {
    const grid = new ElevationGrid({ columns: 256, rows: 256, bounds: [0, 0, 1, 1] })
    const last = grid.heights.length - 1

    grid.heights[last] = 2

    const sources = [sourceAt(grid, 255, 255)]
    const steps = floodSteps(grid, { sources })

    expect(steps.next().done).toBe(false)
    grid.heights.fill(7)
    sources[0] = sourceAt(grid, 0, 0)

    let step = steps.next()

    while (step.done !== true) step = steps.next()

    expect(step.value.sources).toEqual([{ groundHeightMeters: 2 }])
    expect(step.value.atLevel(3).depthsMeters.at(-1)).toBe(1)
    expect(step.value.connectingHeightsMeters[0]).toBeNaN()
  })
})

describe('computeFlood coverage', () => {
  it('distinguishes missing ground from ground cut off by a gap', () => {
    const grid = terrain([
      [9, 9, Number.NaN, 0],
      [9, 2, Number.NaN, 0],
      [9, 9, Number.NaN, 0],
    ])
    const flood = computeFlood(grid, { sources: [sourceAt(grid, 1, 1)] })

    expect(flood.atLevel(2).reachesUnknown).toBe(false)
    expect(flood.atLevel(3)).toMatchObject({ reachesEdge: false, reachesUnknown: true })
    expect(flood.atLevel(10).reachesEdge).toBe(true)
    expect([...flood.connectingHeightsMeters.slice(4, 8)]).toEqual([9, 2, Number.NaN, Infinity])
    expect([...flood.atLevel(10).depthsMeters.slice(4, 8)]).toEqual([1, 8, Number.NaN, 0])
  })

  it('counts half cells on the boundary and quarter cells in the corners at each latitude', () => {
    const grid = terrain(
      [
        [0, 0, 0],
        [1, 1, 1],
        [2, 2, 2],
      ],
      [5, 72, 6, 80],
    )
    const size = (row: number): number => grid.cellMeters(row) * grid.rowMeters(row)
    const flood = computeFlood(grid, { sources: [sourceAt(grid, 1, 1)] })
    const level = flood.atLevel(3)

    expect(level.areaSquareMeters).toBeCloseTo(size(0) + 2 * size(1) + size(2))
    expect(level.volumeCubicMeters).toBeCloseTo(3 * size(0) + 4 * size(1) + size(2))
    expect(level.reachesUnknown).toBe(false)
  })
})

describe('computeFlood sources', () => {
  it('uses the nearest sample across the antimeridian and rejects unusable sources', () => {
    const grid = terrain(
      [
        [Number.NaN, 2, 3],
        [0, 0, 0],
      ],
      [179, 40, 181, 41],
    )
    const from = (longitude: number, latitude: number) => computeFlood(grid, { sources: [{ position: [longitude, latitude, 90] }] })

    expect(from(-179.2, 40.9).sources[0]!.groundHeightMeters).toBe(3)
    expect(from(-179, 40).sources[0]!.groundHeightMeters).toBe(0)
    expect(() => from(179, 41)).toThrow(/unknown/)
    expect(() => from(178.99, 40)).toThrow(/outside/)
    expect(() => from(180, 39.99)).toThrow(/outside/)
    expect(() => from(180, Number.NaN)).toThrow(/outside/)
    expect(() => computeFlood(grid, { sources: [] })).toThrow(/at least one/)
  })

  it('accepts a source on the eastern sample when converting the longitude rounds outwards', () => {
    const grid = new ElevationGrid({ columns: 4, rows: 2, bounds: [0, 0, 0.1, 1] }).sample(() => 3)

    expect(computeFlood(grid, { sources: [sourceAt(grid, 3, 0)] }).sources[0]!.groundHeightMeters).toBe(3)
    expect(() => computeFlood(grid, { sources: [{ position: [0.100001, 0.5] }] })).toThrow(/outside/)
  })

  it('accepts both outer samples after wrapping the longitude at the antimeridian', () => {
    const grid = terrain(
      [
        [1, 2, 3],
        [4, 5, 6],
      ],
      [179.9, 40, 180.1, 41],
    )
    const height = (longitude: number) => computeFlood(grid, { sources: [{ position: [longitude, 41] }] }).sources[0]!.groundHeightMeters

    // The grid's two ends after wrapLongitude rounds outwards.
    expect(height(179.89999999999998)).toBe(1)
    expect(height(-179.89999999999998)).toBe(3)
    expect(() => height(179.899999)).toThrow(/outside/)
    expect(() => height(-179.899999)).toThrow(/outside/)
  })

  it('can pause the search and resume it without rereading the heights', () => {
    const grid = new ElevationGrid({ columns: 50, rows: 50, bounds: [0, 0, 1, 1] }).sample(() => 4)
    const steps = floodSteps(grid, { sources: [sourceAt(grid, 0, 0)] })

    expect(steps.next()).toEqual({ value: 1024 / 2500, done: false })
    grid.heights.fill(20)
    expect(steps.next()).toEqual({ value: 2048 / 2500, done: false })
    const result = steps.next()

    if (result.done !== true) throw new Error('Expected the search to finish after 2500 samples.')

    expect(result.value.atLevel(5).depthsMeters.at(-1)).toBe(1)
  })
})
