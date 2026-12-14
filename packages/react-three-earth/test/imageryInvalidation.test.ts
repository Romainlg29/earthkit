import { RenderTarget } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { COMPOSITION_DEFERRED, ImageryCompositor } from '../src/tiles/imagery/ImageryCompositor.js'
import { RefCountedCache } from '../src/vector/RefCountedCache.js'
import { boundsToMercatorRectangles, tileOverlaps } from '../src/vector/worker/rectangles.js'
import { fakeRenderer } from './helpers/overlayFixtures.js'

describe('boundsToMercatorRectangles', () => {
  it('splits bounds crossing the antimeridian and spans every longitude past 360°', () => {
    const [east, west] = boundsToMercatorRectangles({ westDegrees: 170, southDegrees: -10, eastDegrees: -170, northDegrees: 10 })

    expect(east!.minimumX).toBeCloseTo(350 / 360)
    expect(east!.maximumX).toBe(1)
    expect(west!.minimumX).toBe(0)
    expect(west!.maximumX).toBeCloseTo(10 / 360)
    expect(east!.minimumY).toBeCloseTo(west!.minimumY)
    expect(boundsToMercatorRectangles({ westDegrees: 190, southDegrees: 0, eastDegrees: 200, northDegrees: 1 })[0]!.minimumX).toBeCloseTo(10 / 360) // 190° E is 170° W
    const whole = boundsToMercatorRectangles({ westDegrees: -180, southDegrees: -90, eastDegrees: 180, northDegrees: 90 })

    expect(whole).toHaveLength(1)
    expect(whole[0]!.minimumX).toBe(0)
    expect(whole[0]!.maximumX).toBe(1)
    expect(whole[0]!.minimumY).toBeLessThanOrEqual(0)
    expect(whole[0]!.maximumY).toBeGreaterThanOrEqual(1)
  })

  it('keeps a point on the tiles it lies on, and leaves out tiles that only share an edge with the bounds', () => {
    const point = boundsToMercatorRectangles({ westDegrees: 0, southDegrees: 0, eastDegrees: 0, northDegrees: 0 })

    // The point (0, 0) is the corner of the four zoom 1 tiles.
    expect([tileOverlaps(0, 0, 1, point), tileOverlaps(1, 0, 1, point), tileOverlaps(0, 1, 1, point), tileOverlaps(1, 1, 1, point)]).toEqual([
      true,
      true,
      true,
      true,
    ])
    const eastHalf = boundsToMercatorRectangles({ westDegrees: 0, southDegrees: -80, eastDegrees: 180, northDegrees: 80 })

    expect(tileOverlaps(0, 0, 1, eastHalf)).toBe(false)
    expect(tileOverlaps(1, 0, 1, eastHalf)).toBe(true)
  })

  it('states the fix for bad bounds', () => {
    expect(() => boundsToMercatorRectangles({ westDegrees: 0, southDegrees: 10, eastDegrees: 1, northDegrees: 0 })).toThrow(/swap them/)
    expect(() => boundsToMercatorRectangles({ westDegrees: Number.NaN, southDegrees: 0, eastDegrees: 1, northDegrees: 1 })).toThrow(/finite degrees/)
  })
})

describe('RefCountedCache.discard', () => {
  it('frees an unused value now, and a leased one when its lease ends, while the key loads again', async () => {
    let version = 0
    const dispose = vi.fn()
    const cache = new RefCountedCache({ load: () => Promise.resolve({ version: ++version }), dispose, getByteLength: () => 1, retainedBytes: 100 })
    const old = cache.acquire('a')

    expect(await old.promise).toEqual({ version: 1 })
    cache.discard('a')
    const fresh = cache.acquire('a')

    expect(await fresh.promise).toEqual({ version: 2 })
    expect(dispose).not.toHaveBeenCalled()
    old.release()
    old.release() // a second release does nothing
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(dispose).toHaveBeenCalledWith({ version: 1 }, 'a')
    fresh.release()
    expect(dispose).toHaveBeenCalledTimes(1) // kept for reuse
    cache.discard('a')
    expect(dispose).toHaveBeenCalledWith({ version: 2 }, 'a')
    expect(cache.size).toBe(0)
  })
})

describe('RefCountedCache.dispose', () => {
  it('ignores leases released after it, so a disposed cache keeps nothing', async () => {
    const dispose = vi.fn()
    const cache = new RefCountedCache({ load: () => Promise.resolve({}), dispose, getByteLength: () => 1, retainedBytes: 100 })
    const lease = cache.acquire('a')

    await lease.promise
    cache.dispose()
    lease.release()
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(cache.size).toBe(0)
  })
})

describe('ImageryCompositor queues, first textures first', () => {
  it('draws first textures of visible tiles, then recompositions, then preloads, and runs frame tasks once first', async () => {
    const compositor = new ImageryCompositor({ budgetMilliseconds: Infinity })
    const order: string[] = []
    const queue = (name: string, priority: 'waited' | 'recomposition' | 'preload') =>
      compositor.enqueueRender(new RenderTarget(1, 1), () => void order.push(name), undefined, priority)
    const done = Promise.all([queue('preload', 'preload'), queue('recomposition', 'recomposition'), queue('waited', 'waited')])
    const task = vi.fn(() => void order.push('task'))

    compositor.runBeforeNextRender(task)
    compositor.runBeforeNextRender(task)
    expect(compositor.pendingCount).toBe(3)
    compositor.render(fakeRenderer())
    await done
    expect(order).toEqual(['task', 'waited', 'recomposition', 'preload'])
    expect(task).toHaveBeenCalledTimes(1)
  })
})

describe('ImageryCompositor queues, deferred compositions', () => {
  it('keeps a deferred composition queued at its place, unsettled, and draws it once it can', async () => {
    const compositor = new ImageryCompositor({ budgetMilliseconds: Infinity })
    const order: string[] = []
    let ready = false
    const deferred = compositor.enqueueRender(
      new RenderTarget(1, 1),
      () => {
        if (!ready) return COMPOSITION_DEFERRED

        order.push('deferred')
      },
      undefined,
      'waited',
    )
    const settled = vi.fn()

    void deferred.then(settled)
    const later = compositor.enqueueRender(new RenderTarget(1, 1), () => void order.push('later'), undefined, 'waited')

    expect(compositor.render(fakeRenderer())).toBe(1)
    await later
    expect(order).toEqual(['later'])
    expect(compositor.pendingCount).toBe(1)
    expect(settled).not.toHaveBeenCalled()

    const aborted = new AbortController()
    const cancelled = compositor.enqueueRender(
      new RenderTarget(1, 1),
      () => {
        aborted.abort() // aborted while it defers: not queued again

        return COMPOSITION_DEFERRED
      },
      aborted.signal,
      'waited',
    )

    void cancelled.catch(() => {})
    ready = true
    expect(compositor.render(fakeRenderer())).toBe(1)
    await deferred
    expect(order).toEqual(['later', 'deferred'])
    expect(compositor.pendingCount).toBe(0)
    await expect(cancelled).rejects.toBeDefined()
  })
})
