import { describe, expect, it } from 'vitest'

import {
  cellLevel,
  cellSizeRadians,
  chosenCell,
  patchWeight,
  regionCandidates,
  startLevelForRegion,
  visibleCount,
  type ScatterRegion,
} from '../src/placement/index.js'

const keyOf = (candidate: { column: number; row: number }) => `${candidate.column},${candidate.row}`

const collect = (region: ScatterRegion, spacingMeters: number, level: number, seed = 1) => {
  // The generator reuses one object: copy each.
  const candidates = []

  for (const candidate of regionCandidates(region, spacingMeters, level, seed)) candidates.push({ ...candidate })

  return candidates
}

describe('the block hierarchy', () => {
  it('chooses at every level below the cells a block chooses, for negative columns and rows too', () => {
    for (const [blockColumn, blockRow] of [
      [3, 5],
      [-7, 2],
      [-1, -1],
      [123_456, -98_765],
    ] as const) {
      for (let level = 0; level <= 8; level++) {
        const [column, row] = chosenCell(level, blockColumn, blockRow, 42)

        expect(column >> level).toBe(blockColumn)
        expect(row >> level).toBe(blockRow)
        expect(cellLevel(column, row, 0, 42)).toBeGreaterThanOrEqual(level)
      }
    }
  })

  it('keeps about one cell in four per level', () => {
    const cells = collect([0.1, 0.2, 0.1 + cellSizeRadians(10) * 256, 0.2 + cellSizeRadians(10) * 256], 10, 0)

    for (let level = 1; level <= 3; level++) {
      const share = cells.filter(cell => cell.level >= level).length / cells.length

      expect(share).toBeGreaterThan(0.6 / 4 ** level)
      expect(share).toBeLessThan(1.5 / 4 ** level)
    }
  })
})

describe('regionCandidates', () => {
  const west = 0.3
  const south = -0.4
  const size = cellSizeRadians(10) * 100

  it('places the same objects in a tile and in its four children, each once', () => {
    const parent = collect([west, south, west + size, south + size], 10, 0)
    const half = size / 2
    const children = [
      ...collect([west, south, west + half, south + half], 10, 0),
      ...collect([west + half, south, west + size, south + half], 10, 0),
      ...collect([west, south + half, west + half, south + size], 10, 0),
      ...collect([west + half, south + half, west + size, south + size], 10, 0),
    ]

    expect(children.length).toBe(parent.length)
    expect(new Set(children.map(candidate => keyOf(candidate)))).toEqual(new Set(parent.map(candidate => keyOf(candidate))))
    expect(parent.length).toBeGreaterThan(9000)
  })

  it('walks only the coarse levels of a coarse tile, and finds exactly those objects of the fine walk', () => {
    const fine = collect([west, south, west + size, south + size], 10, 0)
    const coarse = collect([west, south, west + size, south + size], 10, 2)

    expect(new Set(coarse.map(candidate => keyOf(candidate)))).toEqual(
      new Set(fine.filter(candidate => candidate.level >= 2).map(candidate => keyOf(candidate))),
    )
    for (const candidate of coarse) expect(candidate.level).toBeGreaterThanOrEqual(2)
  })

  it('changes with the seed', () => {
    const first = collect([west, south, west + size / 4, south + size / 4], 10, 0, 1)
    const second = collect([west, south, west + size / 4, south + size / 4], 10, 0, 2)
    const firstPoints = new Set(first.map(candidate => candidate.longitudeRadians))

    expect(second.filter(candidate => firstPoints.has(candidate.longitudeRadians)).length).toBeLessThan(second.length / 10)
  })

  it('drops cells towards the poles to keep the density per square metre', () => {
    const equator = collect([0, 0, size, size], 10, 0).length
    const north = collect([0, 1.2, size, 1.2 + size], 10, 0).length

    expect(north / equator).toBeGreaterThan(Math.cos(1.2) * 0.85)
    expect(north / equator).toBeLessThan(Math.cos(1.2) * 1.15)
  })
})

describe('startLevelForRegion', () => {
  it('is 0 for a small tile and grows by one per factor of four in cells', () => {
    const size = cellSizeRadians(10) * 100

    expect(startLevelForRegion([0, 0, size, size], 10, 16_384)).toBe(0)
    // 40,000 cells: 2.4 times the maximum, one level up. 640,000: 39 times, three levels.
    expect(startLevelForRegion([0, 0, size * 2, size * 2], 10, 16_384)).toBe(1)
    expect(startLevelForRegion([0, 0, size * 8, size * 8], 10, 16_384)).toBe(3)
  })
})

describe('patchWeight', () => {
  it('covers about the share of the ground asked for', () => {
    for (const coverage of [0.25, 0.5, 0.75]) {
      let inside = 0
      const samples = 4000
      const patches = { coverage, patchSizeMeters: 500, seed: 9 }

      for (let index = 0; index < samples; index++) inside += patchWeight((index % 63) * 1e-4, Math.floor(index / 63) * 1e-4, patches)

      expect(inside / samples).toBeGreaterThan(coverage - 0.15)
      expect(inside / samples).toBeLessThan(coverage + 0.15)
    }

    expect(patchWeight(0.1, 0.1, { coverage: 1, patchSizeMeters: 500, seed: 9 })).toBe(1)
    expect(patchWeight(0.1, 0.1, { coverage: 0, patchSizeMeters: 500, seed: 9 })).toBe(0)
  })
})

describe('visibleCount', () => {
  const ranks = new Float32Array([5.5, 4.2, 3.9, 2.1, 1.5, 0.7, 0.2])

  it('shows everything inside the full density distance', () => {
    expect(visibleCount(ranks, ranks.length, 100, 400)).toBe(7)
  })

  it('shows the objects whose rank reaches the distance', () => {
    // log2(1600 / 400) = 2: ranks of 2 and more.
    expect(visibleCount(ranks, ranks.length, 1600, 400)).toBe(4)
    expect(visibleCount(ranks, ranks.length, 400 * 2 ** 6, 400)).toBe(0)
  })
})
