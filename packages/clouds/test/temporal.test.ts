import { describe, expect, it } from 'vitest'

import { CLOUD_QUALITY_LEVELS } from '../src/index.js'
import { cloudFrameOffset } from '../src/temporal.js'

describe('Clouds temporal upscaling', () => {
  it('offsets the rays within their pixel, differently each frame over eight frames', () => {
    const offsets = Array.from({ length: 8 }, (_value, frame) => cloudFrameOffset(frame))

    for (const offset of offsets) {
      expect(Math.abs(offset.x)).toBeLessThanOrEqual(0.5)
      expect(Math.abs(offset.y)).toBeLessThanOrEqual(0.5)
    }

    expect(new Set(offsets.map(offset => `${offset.x},${offset.y}`)).size).toBe(8)
    expect(cloudFrameOffset(8).equals(offsets[0]!)).toBe(true)
    // Spread evenly: they average near the pixel's centre.
    const mean = offsets.reduce((sum, offset) => sum + offset.x + offset.y, 0) / 16

    expect(Math.abs(mean)).toBeLessThan(0.1)
  })

  it('draws a quarter of the pixels at high and ultra, every pixel at low', () => {
    expect(CLOUD_QUALITY_LEVELS.high.resolutionScale).toBe(0.5)
    expect(CLOUD_QUALITY_LEVELS.ultra.resolutionScale).toBe(0.5)
    expect(CLOUD_QUALITY_LEVELS.low.resolutionScale).toBe(1)
  })
})
