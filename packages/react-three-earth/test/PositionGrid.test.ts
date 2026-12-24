import { describe, expect, it } from 'vitest'

import { PositionGrid, queryVolume, type GeographicVolume } from '../src/query/index.js'
import { columnsOf, createRandom } from './helpers/findInVolume.js'

const random = createRandom(19)

const createPositions = (count: number) =>
  Array.from({ length: count }, (_unused, index): [number, number, number] => {
    // On the cells' own limits too, the poles and both ways to write a longitude.
    if (index % 4 === 0) return [Math.round(random() * 90) * 4 - 180, Math.round(random() * 45) * 4 - 90, Math.round(random() * 8) * 2500 - 2500]

    return [random() * 540 - 180, random() * 180 - 90, random() * 20_000 - 2000]
  })

const createVolume = (): GeographicVolume => {
  const longitude = random() * 360 - 180
  const latitude = random() * 180 - 90
  const size = random() < 0.2 ? random() * 200 : random() * 15
  const heights = random() < 0.5 ? {} : { minimumHeightMeters: 2500, maximumHeightMeters: 2500 + random() * 9000 }
  const kind = Math.floor(random() * 3)

  if (kind === 0) {
    return { westDegrees: longitude, eastDegrees: longitude + size, southDegrees: latitude, northDegrees: latitude + size / 2, ...heights }
  }

  if (kind === 1) return { center: [longitude, latitude, 5000], radiusMeters: size * 60_000 }

  const reach = Math.min(size, 80)
  const outline = Array.from({ length: 7 }, (_unused, side) => [longitude + reach * Math.cos(side), latitude + reach * Math.sin(side)])

  return { polygon: { type: 'Polygon', coordinates: [outline] }, ...heights }
}

describe('PositionGrid', () => {
  it('finds what queryVolume finds, with cells of any size', () => {
    for (const cellDegrees of [0.25, 2, 7, 90]) {
      const grid = new PositionGrid({ cellDegrees })
      let total = 0

      // Fewer positions after more.
      for (const count of [3000, 500]) {
        const positions = columnsOf(createPositions(count))
        const scanned = new Uint32Array(count)
        const found = new Uint32Array(count)

        grid.update(positions)
        for (let query = 0; query < 60; query++) {
          const volume = createVolume()
          const expected = scanned.subarray(0, queryVolume(volume, positions, scanned))

          expect(found.subarray(0, grid.query(volume, found)).toSorted()).toEqual(expected)
          total += expected.length
        }
      }

      expect(total).toBeGreaterThan(1000)
    }
  })

  it('leaves out positions with a NaN and those past count, and finds nothing before its first update', () => {
    const world = { westDegrees: -180, southDegrees: -90, eastDegrees: 180, northDegrees: 90 }
    const positions = columnsOf([
      [Number.NaN, 0, 0],
      [0, Number.NaN, 0],
      [0, 0, Number.NaN],
      [0, 0, 0],
      [1, 1, 1],
    ])
    const grid = new PositionGrid()
    const target = new Uint32Array(5)

    expect(grid.query(world, target)).toBe(0)
    grid.update({ ...positions, count: 4 })
    expect([...target.subarray(0, grid.query(world, target))]).toEqual([3])
    expect(grid.query({ polygon: { type: 'MultiPolygon', coordinates: [] } }, target)).toBe(0)
  })

  it('says what to change', () => {
    expect(() => new PositionGrid({ cellDegrees: 0 })).toThrow(/cellDegrees must be from 0.25 to 90, got 0/)
    const grid = new PositionGrid()

    expect(() => grid.update({ ...columnsOf([[0, 0, 0]]), count: 2 })).toThrow(
      /PositionGrid.update: the position arrays must hold at least 2 values, the shortest holds 1/,
    )
    grid.update(columnsOf([[0, 0, 0]]))
    expect(() => grid.query({ center: [0, 0], radiusMeters: 1 }, new Uint32Array(0))).toThrow(/target must hold at least 1 values/)
  })
})
