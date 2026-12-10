import { RenderTarget } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import type { GeographicBounds } from '../src/core/camera.js'
import { MapStyleSource } from '../src/core/sources.js'
import { COMPOSITION_DEFERRED, ImageryCompositor } from '../src/tiles/imagery/ImageryCompositor.js'
import type { MapStyleBackend } from '../src/vector/MapStyleBackend.js'
import { bucketKey, MapStyleOverlay } from '../src/vector/MapStyleOverlay.js'
import { RefCountedCache } from '../src/vector/RefCountedCache.js'
import { MapStyleProcessor } from '../src/vector/worker/MapStyleProcessor.js'
import { boundsToMercatorRectangles, tileOverlaps } from '../src/vector/worker/rectangles.js'
import type { ImageChange, TileBucket, TileRequest } from '../src/vector/worker/types.js'
import { createFakeFetch } from './helpers/encodeArchives.js'
import { encodeVectorTile } from './helpers/encodeVectorTile.js'
import { fakeRenderer, boundsAround, TestOverlay, tileCenter, neighbour, outOfReach, farAway, tile31, tile21 } from './helpers/invalidateHelpers.js'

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

describe('ImageryCompositor queues (1 of 2)', () => {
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

describe('ImageryCompositor queues (2 of 2)', () => {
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

describe('MapStyleOverlay.invalidate (1 of 2)', () => {
  it('redraws in place only the regions whose tiles (labels of neighbours included) overlap the bounds', async () => {
    const overlay = new TestOverlay()
    const textures = await Promise.all(
      [tileCenter, neighbour, farAway, outOfReach].map(range => {
        const locked = overlay.lockTexture(range)

        return overlay.settle().then(() => locked)
      }),
    )

    expect(overlay.draws).toHaveLength(4)
    overlay.draws.length = 0
    overlay.processed.length = 0

    overlay.serverVersions.set(tile31, 2)
    const bounds = boundsAround(0.8, 0.55, 0.85, 0.6) // inside tile (3, 1)

    overlay.invalidate(bounds)
    overlay.invalidate(bounds) // coalesced with the first
    expect(overlay.recompositionsPending).toBe(2)
    await overlay.settle()

    expect(overlay.drawsOf(tileCenter)).toHaveLength(1)
    expect(overlay.drawsOf(neighbour)).toHaveLength(1)
    expect(overlay.drawsOf(farAway)).toHaveLength(0)
    expect(overlay.drawsOf(outOfReach)).toHaveLength(0)
    expect(overlay.drawsOf(tileCenter)[0]!.versions.get(tile31)).toBe(2)
    // Into the same texture the terrain already samples.
    expect(overlay.drawsOf(tileCenter)[0]!.output.texture).toBe(textures[0])
    // Only the changed tile was processed again; its unchanged neighbours came from the cache.
    expect(overlay.processed).toEqual([tile31])
    expect(overlay.invalidations).toHaveLength(2)
    expect(overlay.recompositionsPending).toBe(0)
  })

  it('handles bounds crossing the antimeridian', async () => {
    const overlay = new TestOverlay()
    // Zoom 5 regions (tiles of 1/32): on either side of the antimeridian, and one at the prime meridian.
    const size = 1 / 64
    const west = [0, 0.5, size, 0.5 + size]
    const east = [1 - size, 0.5, 1, 0.5 + size]
    const middle = [0.5, 0.5, 0.5 + size, 0.5 + size]

    for (const range of [west, east, middle]) {
      void overlay.lockTexture(range)
      await overlay.settle()
    }

    overlay.draws.length = 0
    overlay.invalidate({ westDegrees: 175, southDegrees: 1, eastDegrees: -175, northDegrees: 2 })
    await overlay.settle()
    expect(overlay.drawsOf(west)).toHaveLength(1)
    expect(overlay.drawsOf(east)).toHaveLength(1)
    expect(overlay.drawsOf(middle)).toHaveLength(0)
  })
})

describe('MapStyleOverlay.invalidate (2 of 2)', () => {
  it('ends with fresh content when invalidated while a region is still loading', async () => {
    const overlay = new TestOverlay()

    overlay.holdTiles = true
    const texture = overlay.lockTexture(tileCenter)

    await overlay.settle()
    expect(overlay.draws).toHaveLength(0)
    // The tiles were requested at version 1; the data changes, then they arrive (stale).
    overlay.serverVersions.set(tile21, 2)
    overlay.invalidate()
    expect(overlay.recompositionsPending).toBe(1)
    overlay.holdTiles = false
    overlay.releaseHeldTiles()
    await overlay.settle()
    await texture
    const draws = overlay.drawsOf(tileCenter)

    expect(draws.map(draw => draw.versions.get(tile21))).toEqual([1, 2]) // shown at once, then redrawn
    expect(draws[1]!.output).toBe(draws[0]!.output)
    expect(overlay.recompositionsPending).toBe(0)
  })

  it('redraws once more when invalidated during a redraw, and stops redrawing a released region', async () => {
    const overlay = new TestOverlay()

    void overlay.lockTexture(tileCenter)
    await overlay.settle()
    overlay.holdTiles = true
    overlay.serverVersions.set(tile21, 2)
    overlay.invalidate()
    await overlay.settle() // the redraw waits for its tiles
    overlay.serverVersions.set(tile21, 3)
    overlay.invalidate()
    overlay.holdTiles = false
    overlay.releaseHeldTiles()
    await overlay.settle()
    expect(overlay.drawsOf(tileCenter).map(draw => draw.versions.get(tile21))).toEqual([1, 2, 3])

    overlay.holdTiles = true
    overlay.invalidate()
    await overlay.settle()
    overlay.releaseTexture(tileCenter)
    overlay.releaseHeldTiles()
    await overlay.settle()
    expect(overlay.drawsOf(tileCenter)).toHaveLength(3)
    expect(overlay.recompositionsPending).toBe(0)
  })
})

describe('MapStyleSource.invalidate', () => {
  it('reaches every live overlay of the source', () => {
    const source = new MapStyleSource({ url: 'https://maps.test/style.json' })
    const first = source.createOverlay({ opacity: 1 })
    const second = source.createOverlay({ opacity: 1 })
    const firstInvalidate = vi.spyOn(first, 'invalidate')
    const secondInvalidate = vi.spyOn(second, 'invalidate')

    second.dispose()
    source.invalidate({ westDegrees: 0, southDegrees: 0, eastDegrees: 1, northDegrees: 1 })
    expect(firstInvalidate).toHaveBeenCalledTimes(1)
    expect(secondInvalidate).not.toHaveBeenCalled()
    first.dispose()
  })
})
