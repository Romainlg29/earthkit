import { describe, expect, it } from 'vitest'

import { PolygonFill } from '../src/inland/PolygonFill.js'

const SIZE = 16

const cover = (polygons: number[][][], fill = new PolygonFill(SIZE)) => {
  const coverage = new Float32Array(SIZE * SIZE)

  for (const _step of fill.cover(
    polygons.map(rings => rings.map(ring => Float64Array.from(ring))),
    coverage,
  )) {
    // Runs to the end.
  }

  return coverage
}
const area = (coverage: Float32Array) => coverage.reduce((sum, share) => sum + share, 0)
const box = (west: number, south: number, east: number, north: number) => [west, south, east, south, east, north, west, north]

describe('PolygonFill', () => {
  it('covers texels by their share, less the holes', () => {
    const coverage = cover([[box(2, 2, 10.5, 10), box(4, 4, 6, 6)]])

    expect(area(coverage)).toBeCloseTo(8.5 * 8 - 4, 5)
    expect(coverage[3 * SIZE + 10]).toBeCloseTo(0.5, 5)
    expect(coverage[5 * SIZE + 5]).toBe(0)
  })

  it('clips what passes the map', () => {
    expect(area(cover([[box(-50, -50, 60, 60)]]))).toBe(SIZE * SIZE)
    expect(area(cover([[box(-50, 2, -10, 6)], [box(2, 20, 6, 30)], [], [[]]]))).toBe(0)
  })

  it('counts a vertex on a scanline once', () => {
    // Scanlines are at 1/8, 3/8, …: the points at the left and right are on one
    expect(area(cover([[[2, 8.125, 8, 2.125, 14, 8.125, 8, 14.125]]]))).toBeCloseTo(72, 0)
  })

  it('sorts the crossings of a shore that runs back and forth', () => {
    const teeth = Array.from({ length: 60 }, (_value, index) => [15 - index / 5, 2, 14.9 - index / 5, 14]).flat()
    const coverage = cover([[[...teeth, 3, 15, 15, 15]]])

    expect(Math.max(...coverage)).toBeLessThanOrEqual(1)
    expect(coverage[8 * SIZE + 8]).toBeCloseTo(0.5, 1)
  })

  it('leaves nothing of a larger polygon for the next', () => {
    const fill = new PolygonFill(SIZE)
    const circle = Array.from({ length: 5000 }, (_value, index) => [
      8 + 7 * Math.cos((index / 2500) * Math.PI),
      8 + 7 * Math.sin((index / 2500) * Math.PI),
    ]).flat()

    expect(area(cover([[circle]], fill))).toBeCloseTo(49 * Math.PI, 0)
    expect(area(cover([[box(3, 3, 5, 5)]], fill))).toBe(4)
  })

  it('leaves nothing of a fill given up part-way', () => {
    const fill = new PolygonFill(SIZE)
    const circle = Float64Array.from({ length: 10000 }, (_value, index) => 8 + 7 * (index % 2 ? Math.sin(index / 1591.5) : Math.cos(index / 1591.5)))

    fill.cover([[circle]], new Float32Array(SIZE * SIZE)).next()

    expect(cover([[box(3, 3, 5, 5)]], fill)).toEqual(cover([[box(3, 3, 5, 5)]]))
  })
})
