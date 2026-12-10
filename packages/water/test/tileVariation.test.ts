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
    for (const [a, b] of weightsOverGrid(0, 0.37, 30)) {
      expect(a * a + b * b * WAVE_TILE_VARIATION_SCALE ** 2).toBeCloseTo(1, 12)
      expect(a).toBeGreaterThanOrEqual(0)
      expect(b).toBeGreaterThanOrEqual(0)
    }
  })

  it('gives neighbouring tiles different mixes, every cascade its own', () => {
    for (let index = 0; index < WAVE_CASCADE_LENGTHS_METERS.length; index++) {
      // One point in each of 20 × 20 tiles: the same place in every tile, which repeats without the variation.
      // The second copy's share of the height variance, 0 to 1.
      const second = weightsOverGrid(index, 1, 20).map(([, b]) => b * WAVE_TILE_VARIATION_SCALE)
      const mean = second.reduce((sum, b) => sum + b, 0) / second.length
      const spread = Math.sqrt(second.reduce((sum, b) => sum + (b - mean) ** 2, 0) / second.length)

      // Both copies take whole tiles somewhere, and the mix differs a lot from tile to tile.
      expect(Math.min(...second)).toBeLessThan(0.05)
      expect(Math.max(...second)).toBeGreaterThan(0.95)
      expect(spread).toBeGreaterThan(0.25)
      let jumps = 0

      for (let at = 1; at < second.length; at++) if (Math.abs(second[at]! - second[at - 1]!) > 0.2) jumps++

      expect(jumps / second.length).toBeGreaterThan(0.3)
    }

    // The cascades do not mix in step.
    const first = weightsOverGrid(0, 1, 10).map(([, b]) => b)
    const next = weightsOverGrid(1, 1, 10).map(([, b]) => b)

    expect(first.some((b, at) => Math.abs(b - next[at]!) > 0.5)).toBe(true)
  })

  it('takes the first copy alone where the two copies read the same texel', () => {
    const lag = 1 - 1 / WAVE_TILE_VARIATION_SCALE

    for (let n = -4; n <= 4; n++) {
      for (let m = -4; m <= 4; m++) {
        // u (1 − 1 / scale) − offset whole: both copies read the same texel there.
        const [a, b] = tileVariationWeights(0, (n + WAVE_TILE_VARIATION_OFFSET[0]) / lag, (m + WAVE_TILE_VARIATION_OFFSET[1]) / lag)

        expect(b).toBe(0)
        expect(a).toBe(1)
      }
    }
  })

  it('reads the copy at a scale that never lines up with the tile', () => {
    // No small whole ratio p / q (q up to 8) within half a percent: the two grids meet again only far apart.
    for (let q = 1; q <= 8; q++) expect(Math.abs(WAVE_TILE_VARIATION_SCALE * q - Math.round(WAVE_TILE_VARIATION_SCALE * q))).toBeGreaterThan(0.005 * q)
  })
})
