import { describe, expect, it } from 'vitest'

import { AdaptiveResolutionScale, AUTO_RESOLUTION_SCALES } from '../src/core/adaptiveResolutionScale.js'

const REFRESH_SECONDS = 1 / 60

/** A frame's interval on a display at `refreshSeconds`: the GPU's time rounded up to the next refresh. */
const presented = (gpuSeconds: number, refreshSeconds = REFRESH_SECONDS): number => Math.ceil(gpuSeconds / refreshSeconds - 1e-6) * refreshSeconds

/** Runs `frames` frames whose interval `frameSeconds` gives from the scale drawn; returns the scales picked, one per change. */
const run = (adaptive: AdaptiveResolutionScale, frames: number, frameSeconds: (scale: number) => number): number[] => {
  const changes: number[] = []

  for (let frame = 0; frame < frames; frame++) {
    if (adaptive.measure(frameSeconds(adaptive.resolutionScale))) changes.push(adaptive.resolutionScale)
  }

  return changes
}

/**
 * Frames of one refresh with a two-refresh one often enough that the mean is the GPU's time at full resolution, which
 * `fullResolutionSeconds` gives per frame, times the pixels drawn.
 */
const meanBound = (fullResolutionSeconds: (frame: number) => number) => {
  let frame = 0
  let missed = 0

  return (scale: number): number => {
    const gpuSeconds = fullResolutionSeconds(frame++) * scale * scale

    if (gpuSeconds <= REFRESH_SECONDS) return REFRESH_SECONDS

    missed += gpuSeconds / REFRESH_SECONDS - 1
    if (missed < 1) return REFRESH_SECONDS

    missed -= 1

    return 2 * REFRESH_SECONDS
  }
}

/** A GPU-bound frame: its time follows the pixels drawn (the scale squared). */
const gpuBound = (fullResolutionSeconds: number) => (scale: number) => presented(fullResolutionSeconds * scale * scale)

describe('AdaptiveResolutionScale', () => {
  it('stays at full resolution while frames keep up with the display', () => {
    const adaptive = new AdaptiveResolutionScale()

    expect(run(adaptive, 60 * 120, gpuBound(0.012))).toEqual([])
    expect(adaptive.resolutionScale).toBe(1)
  })

  it('steps down on a slow GPU to the first scale that holds 60 frames per second, and stays there', () => {
    const adaptive = new AdaptiveResolutionScale()
    // 25 ms at full resolution: 0.85 draws in 18 ms (still a frame in two), 0.7 in 12 ms.
    const changes = run(adaptive, 60 * 600, gpuBound(0.025))

    expect(changes.slice(0, 2)).toEqual([0.85, 0.7])
    expect(adaptive.resolutionScale).toBe(0.7)
    // Tries of 0.85 that fail wait twice as long each time: a handful in ten minutes, never a back and forth.
    expect(changes.length).toBeLessThanOrEqual(2 + 2 * 5)
  })

  it('goes back to full resolution when lowering it shortened nothing (a busy main thread), and does not step down again', () => {
    const adaptive = new AdaptiveResolutionScale()
    const changes = run(adaptive, 60 * 300, () => 0.026)

    expect(changes).toEqual([0.85, 0.7, 0.6, 1])
    expect(adaptive.resolutionScale).toBe(1)
  })

  it('counts a display that refreshes 30 times a second as such: full resolution, after one descent that gained nothing', () => {
    const adaptive = new AdaptiveResolutionScale()
    const changes = run(adaptive, 30 * 600, scale => presented(0.01 * scale * scale, 1 / 30))

    expect(changes).toEqual([0.85, 0.7, 0.6, 1])
  })

  it('steps down again on a 30 Hz display once the GPU falls behind it, and back up once it keeps up', () => {
    const adaptive = new AdaptiveResolutionScale()
    let fullResolutionSeconds = 0.01

    run(adaptive, 30 * 60, scale => presented(fullResolutionSeconds * scale * scale, 1 / 30))
    expect(adaptive.resolutionScale).toBe(1)

    fullResolutionSeconds = 0.045
    run(adaptive, 30 * 30, scale => presented(fullResolutionSeconds * scale * scale, 1 / 30))
    expect(adaptive.resolutionScale).toBe(0.85)

    fullResolutionSeconds = 0.01
    run(adaptive, 30 * 120, scale => presented(fullResolutionSeconds * scale * scale, 1 / 30))
    expect(adaptive.resolutionScale).toBe(1)
  })

  it('raises the scale again once the scene costs less, a step at a time', () => {
    const adaptive = new AdaptiveResolutionScale()
    let fullResolutionSeconds = 0.04

    run(adaptive, 60 * 30, scale => gpuBound(fullResolutionSeconds)(scale))
    expect(adaptive.resolutionScale).toBe(AUTO_RESOLUTION_SCALES.at(-1))

    fullResolutionSeconds = 0.01
    const changes = run(adaptive, 60 * 120, scale => gpuBound(fullResolutionSeconds)(scale))

    expect(changes).toEqual([0.7, 0.85, 1])
  })

  it('leaves pauses and frames nothing asked for out', () => {
    const adaptive = new AdaptiveResolutionScale()

    for (let frame = 0; frame < 600; frame++) {
      expect(adaptive.measure(frame % 2 === 0 ? 5 : Number.NaN)).toBe(false)
    }

    expect(adaptive.resolutionScale).toBe(1)
  })
})

describe('AdaptiveResolutionScale on a scale a try reached', () => {
  it('leaves a finer scale that only reaches 54 frames per second, and tries it again ever more rarely', () => {
    const adaptive = new AdaptiveResolutionScale()
    const changes = run(
      adaptive,
      60 * 600,
      meanBound(frame => (frame < 180 ? 0.024 : 0.0187)),
    )

    expect(changes[0]).toBe(0.85)
    expect(adaptive.resolutionScale).toBe(0.85)
    expect(changes.length).toBeLessThanOrEqual(1 + 2 * 6)
  })

  it('keeps a finer scale that holds 58 frames per second', () => {
    const adaptive = new AdaptiveResolutionScale()
    const changes = run(
      adaptive,
      60 * 600,
      meanBound(frame => (frame < 180 ? 0.024 : 0.0172)),
    )

    expect(changes).toEqual([0.85, 1])
  })

  it('still goes back to full resolution on a busy main thread after a try reached it', () => {
    const adaptive = new AdaptiveResolutionScale()
    let frame = 0
    const changes = run(adaptive, 60 * 400, scale => {
      frame++
      if (frame < 600) return presented(0.024 * scale * scale)

      return frame < 60 * 100 ? presented(0.0155 * scale * scale) : 0.026
    })

    expect(changes.slice(-4)).toEqual([0.85, 0.7, 0.6, 1])
  })
})
