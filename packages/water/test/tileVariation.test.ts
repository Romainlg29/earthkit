import { describe, expect, it } from 'vitest'

import { tileVariationWeights, WAVE_TILE_VARIATION_OFFSET, WAVE_TILE_VARIATION_SCALE } from '../src/waves/tileVariation.js'
import { WAVE_CASCADE_LENGTHS_METERS } from '../src/waves/WaveField.js'

/** The weights over a grid of points, `step` tiles apart, for cascade `index`. */
const weightsOverGrid = (index: number, step: number, count: number): [number, number][] => {
  const weights: [number, number][] = []

  for (let row = 0; row < count; row++) {
    for (let column = 0; column < count; column++) weights.push(tileVariationWeights(index, column * step + 0.13, row * step + 0.29))
  }

  return weights
}

describe('tile variation', () => {
  it('mixes the two copies keeping the height variance, the copy being the sea scaled up', () => {
    for (const [firstWeight, secondWeight] of weightsOverGrid(0, 0.37, 30)) {
      expect(firstWeight * firstWeight + secondWeight * secondWeight * WAVE_TILE_VARIATION_SCALE ** 2).toBeCloseTo(1, 12)
      expect(firstWeight).toBeGreaterThanOrEqual(0)
      expect(secondWeight).toBeGreaterThanOrEqual(0)
    }
  })

  it('gives neighbouring tiles different mixes, every cascade its own', () => {
    for (let index = 0; index < WAVE_CASCADE_LENGTHS_METERS.length; index++) {
      // One point in each of 20 × 20 tiles: the same place in every tile, which repeats without the variation.
      // The second copy's share of the height variance, 0 to 1.
      const second = weightsOverGrid(index, 1, 20).map(([, secondWeight]) => secondWeight * WAVE_TILE_VARIATION_SCALE)
      const mean = second.reduce((sum, weight) => sum + weight, 0) / second.length
      const spread = Math.sqrt(second.reduce((sum, weight) => sum + (weight - mean) ** 2, 0) / second.length)

      // Both copies take whole tiles somewhere, and the mix differs a lot from tile to tile.
      expect(Math.min(...second)).toBeLessThan(0.05)
      expect(Math.max(...second)).toBeGreaterThan(0.95)
      expect(spread).toBeGreaterThan(0.25)
      let jumps = 0

      for (let at = 1; at < second.length; at++) if (Math.abs(second[at]! - second[at - 1]!) > 0.2) jumps++

      expect(jumps / second.length).toBeGreaterThan(0.3)
    }

    // The cascades do not mix in step.
    const first = weightsOverGrid(0, 1, 10).map(([, secondWeight]) => secondWeight)
    const next = weightsOverGrid(1, 1, 10).map(([, secondWeight]) => secondWeight)

    expect(first.some((weight, at) => Math.abs(weight - next[at]!) > 0.5)).toBe(true)
  })

  it('takes the first copy alone where the two copies read the same texel', () => {
    const lag = 1 - 1 / WAVE_TILE_VARIATION_SCALE

    for (let column = -4; column <= 4; column++) {
      for (let row = -4; row <= 4; row++) {
        // u (1 − 1 / scale) − offset whole: both copies read the same texel there.
        const [first, second] = tileVariationWeights(0, (column + WAVE_TILE_VARIATION_OFFSET[0]) / lag, (row + WAVE_TILE_VARIATION_OFFSET[1]) / lag)

        expect(second).toBe(0)
        expect(first).toBe(1)
      }
    }
  })

  it('reads the copy at a scale that never lines up with the tile', () => {
    // No small whole ratio p / q (q up to 8) within half a percent: the two grids meet again only far apart.
    for (let denominator = 1; denominator <= 8; denominator++) {
      const scaled = WAVE_TILE_VARIATION_SCALE * denominator

      expect(Math.abs(scaled - Math.round(scaled))).toBeGreaterThan(0.005 * denominator)
    }
  })
})
