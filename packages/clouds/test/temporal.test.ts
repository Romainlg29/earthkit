import { describe, expect, it } from 'vitest'

import { CLOUD_QUALITY_LEVELS } from '../src/index.js'
import { cloudFrameJitter, cloudFrameOffset, cloudHistoryWeight, cloudRebuildFrames } from '../src/temporal.js'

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

  it('starts the march elsewhere each time an offset comes back, so that the frames blended together average the steps', () => {
    /** The widest part of a step that none of these frames starts in. */
    const widestGap = (frames: number[]): number => {
      const starts = frames.map(frame => cloudFrameJitter(frame)).toSorted((first, second) => first - second)

      return Math.max(...starts.map((start, index) => (starts[index + 1] ?? starts[0]! + 1) - start))
    }

    for (let offset = 0; offset < 8; offset++) {
      expect(widestGap([0, 8, 16, 24].map(frame => frame + offset))).toBeLessThan(0.4)
    }

    expect(widestGap([0, 1, 2, 3, 4, 5, 6, 7])).toBeLessThan(0.2)
  })

  it('rebuilds the lowest resolutions from sixteen frames of offsets, each kept about as long', () => {
    expect(cloudRebuildFrames(1 / 3)).toBe(8)
    expect(cloudRebuildFrames(0.25)).toBe(16)
    expect(cloudHistoryWeight(8)).toBeCloseTo(0.9)
    expect(cloudHistoryWeight(16)).toBeGreaterThan(cloudHistoryWeight(8))

    const offsets = Array.from({ length: 16 }, (_value, frame) => cloudFrameOffset(frame, undefined, 16))

    expect(new Set(offsets.map(offset => `${offset.x},${offset.y}`)).size).toBe(16)
    expect(cloudFrameOffset(16, undefined, 16).equals(offsets[0]!)).toBe(true)

    const starts = [0, 16, 32, 48].map(frame => cloudFrameJitter(frame, 16)).toSorted((first, second) => first - second)
    const widest = Math.max(...starts.map((start, index) => (starts[index + 1] ?? starts[0]! + 1) - start))

    expect(widest).toBeLessThan(0.4)
  })

  it('draws fewer pixels than the screen has at every quality: the pass always rebuilds from the frames before', () => {
    for (const { resolutionScale } of Object.values(CLOUD_QUALITY_LEVELS)) expect(resolutionScale).toBeLessThan(1)
  })
})
