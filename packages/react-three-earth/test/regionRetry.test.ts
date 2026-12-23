import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TestOverlay } from './helpers/invalidateHelpers.js'
import { tileCenter } from './helpers/overlayFixtures.js'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** An overlay that keeps no tile nothing uses, with a region of which two tiles failed. */
const setUp = async () => {
  const overlay = new TestOverlay({ retainedTileBytes: 0 })

  overlay.failures = 2
  await expect(overlay.lockTexture(tileCenter)).rejects.toThrow('503')
  await vi.advanceTimersByTimeAsync(500)

  return { overlay, asked: overlay.processed.splice(0) }
}

describe('a region of a map style that failed', () => {
  it('asks only for the tiles that failed when it is asked for again, then lets go of all', async () => {
    const { overlay, asked } = await setUp()

    overlay.releaseTexture(tileCenter)
    await Promise.resolve()
    const locked = overlay.lockTexture(tileCenter)
    const settled = overlay.settle()

    await vi.advanceTimersByTimeAsync(100)
    await settled
    await expect(locked).resolves.toBeDefined()
    expect(asked.length).toBeGreaterThan(2)
    expect(overlay.processed.toSorted()).toEqual(asked.slice(0, 2).toSorted())
    expect(overlay.heldTileCount).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves the tiles still loading alone, so its next try finds them', async () => {
    const overlay = new TestOverlay({ retainedTileBytes: 0 })

    overlay.failures = 1
    overlay.holdTiles = true
    await expect(overlay.lockTexture(tileCenter)).rejects.toThrow('503')
    await vi.advanceTimersByTimeAsync(500)
    const asked = overlay.processed.splice(0)

    overlay.releaseTexture(tileCenter)
    await Promise.resolve()
    const locked = overlay.lockTexture(tileCenter)

    overlay.releaseHeldTiles()
    overlay.holdTiles = false
    const settled = overlay.settle()

    await vi.advanceTimersByTimeAsync(100)
    await settled
    await expect(locked).resolves.toBeDefined()
    expect(overlay.processed).toEqual([asked[0]])
  })

  it('lets go of its tiles once its terrain tile is gone, or when it is not asked for again', async () => {
    const left = await setUp()

    expect(left.overlay.heldTileCount).toBeGreaterThan(0)
    left.overlay.releaseTexture(tileCenter)
    await vi.advanceTimersByTimeAsync(1)
    expect(left.overlay.heldTileCount).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    const waiting = await setUp()
    const removed = vi.spyOn(AbortSignal.prototype, 'removeEventListener')

    await vi.advanceTimersByTimeAsync(119_000)
    expect(waiting.overlay.heldTileCount).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(waiting.overlay.heldTileCount).toBe(0)
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function))
  })
})
