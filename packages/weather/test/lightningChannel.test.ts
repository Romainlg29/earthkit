import { describe, expect, it } from 'vitest'

import { buildLightningChannel } from '../src/index.js'

const pointAt = (positions: Float32Array, index: number) => [positions[index * 3]!, positions[index * 3 + 1]!, positions[index * 3 + 2]!]

describe('buildLightningChannel', () => {
  it('draws the same bolt from the same seed, and another from another', () => {
    const first = buildLightningChannel({ seed: 7, heightMeters: 1500 })
    const again = buildLightningChannel({ seed: 7, heightMeters: 1500 })
    const other = buildLightningChannel({ seed: 8, heightMeters: 1500 })

    expect(Array.from(again.positions)).toEqual(Array.from(first.positions))
    expect(Array.from(other.positions.subarray(0, 60))).not.toEqual(Array.from(first.positions.subarray(0, 60)))
  })

  it('runs a joined trunk from the clouds down to the strike point and on below the ground', () => {
    const { positions, segmentCount } = buildLightningChannel({ seed: 3, heightMeters: 2000, belowGroundMeters: 150 })

    expect(segmentCount).toBeGreaterThan(128)
    expect(segmentCount).toBeLessThanOrEqual(352)
    expect(pointAt(positions, 0)[2]).toBeCloseTo(2000)
    // The trunk's 128 segments join end to start, and the last ends under the strike point.
    for (let segment = 1; segment < 128; segment++) expect(pointAt(positions, segment * 2)).toEqual(pointAt(positions, segment * 2 - 1))

    expect(pointAt(positions, 255)).toEqual([0, 0, -150])

    for (let index = 0; index < segmentCount * 2; index++) {
      const [x, y, z] = pointAt(positions, index)

      expect(z).toBeGreaterThanOrEqual(-150)
      expect(z).toBeLessThanOrEqual(2000 * 1.2)
      expect(Math.hypot(x!, y!)).toBeLessThan(2000 * 1.5)
    }
  })

  it('ends its branches in the air, narrower and fainter than the trunk', () => {
    const { positions, widthsMeters, strengths, segmentCount } = buildLightningChannel({ seed: 11, heightMeters: 1500 })

    for (let segment = 128; segment < segmentCount; segment++) {
      expect(positions[segment * 6 + 5]).toBeGreaterThan(0)
      expect(widthsMeters[segment]).toBeLessThan(widthsMeters[0]!)
      expect(strengths[segment]).toBeLessThan(1)
    }
  })

  it('rejects a height that is not over 0, stating the fix', () => {
    expect(() => buildLightningChannel({ seed: 1, heightMeters: 0 })).toThrow(/heightMeters must be over 0/)
  })
})
