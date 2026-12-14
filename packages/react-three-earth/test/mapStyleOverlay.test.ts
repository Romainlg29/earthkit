import { describe, expect, it, vi } from 'vitest'

import { bucketKey } from '../src/vector/MapStyleOverlay.js'
import { RefCountedCache } from '../src/vector/RefCountedCache.js'
import { overlayWithSource } from './helpers/vectorTileFixtures.js'

describe('RefCountedCache', () => {
  it('loads once per key, keeps released values within the budget, and frees the rest', async () => {
    const load = vi.fn((key: string) => Promise.resolve({ key }))
    const dispose = vi.fn()
    const cache = new RefCountedCache({ load, dispose, getByteLength: () => 10, retainedBytes: 15 })

    await Promise.all([cache.lock('a'), cache.lock('a')])
    expect(load).toHaveBeenCalledTimes(1)
    cache.release('a')
    cache.release('a')
    expect(dispose).not.toHaveBeenCalled() // kept: 10 bytes of 15
    await cache.lock('a')
    expect(load).toHaveBeenCalledTimes(1) // reused
    await cache.lock('b')
    cache.release('a')
    cache.release('b')
    expect(dispose).toHaveBeenCalledWith({ key: 'a' }, 'a') // the oldest goes past the budget
    cache.dispose()
    expect(dispose).toHaveBeenCalledWith({ key: 'b' }, 'b')
  })

  it('aborts a load whose last lock goes before it finishes', async () => {
    let signal: AbortSignal | undefined
    const cache = new RefCountedCache<number>({
      load: (_key, loadSignal) => {
        signal = loadSignal

        return new Promise((_value, reject) => {
          loadSignal.addEventListener('abort', () => reject(loadSignal.reason as Error))
        })
      },
      dispose: () => {},
    })
    const pending = cache.lock('a')

    cache.release('a')
    expect(signal?.aborted).toBe(true)
    await expect(pending).rejects.toThrow()
    expect(cache.size).toBe(0)
  })
})

describe('MapStyleOverlay', () => {
  it('textures a 256-pixel region with the zoom whose 512-pixel tiles cover it', () => {
    const overlay = overlayWithSource(14)

    expect(overlay.calculateLevel([0, 0, 1, 1])).toBe(0)
    expect(overlay.calculateLevel([0, 0, 1 / 8, 1 / 8])).toBe(2)
    expect(overlay.calculateLevel([0, 0, 1 / 8, 1 / 16])).toBe(2) // the larger side decides
    expect(overlay.calculateLevel([0, 0, 1e-9, 1e-9])).toBe(20) // capped at maximumZoom
  })

  it('draws the covering tiles, and a ring of neighbours for labels only, wrapping at the antimeridian', () => {
    const overlay = overlayWithSource(14)
    // The north-west quarter-tile of level 1's tile (0, 0), at zoom 2: tile (0, 0) of level 2.
    const tiles = overlay.getRegionTiles([0, 0.75, 0.25, 1], 2)
    const covered = tiles.filter(tile => !tile.textOnly)

    expect(covered.map(tile => tile.key)).toEqual([bucketKey({ sourceId: 'base', x: 0, y: 0, z: 2, zoom: 2 })])
    const ring = tiles.filter(tile => tile.textOnly)

    expect(ring).toHaveLength(5) // no row above the north edge
    expect(ring.find(tile => tile.column === -1)?.key).toBe(bucketKey({ sourceId: 'base', x: 3, y: 0, z: 2, zoom: 2 }))
  })

  it('skips ring tiles that labels cannot reach from', () => {
    const overlay = overlayWithSource(2)
    // A zoom 6 region in the middle of tile (1, 1) of level 2, overzoomed 16×: labels reach 1/32 of that tile.
    const region = [0.37, 0.62, 0.38, 0.63]

    expect(overlay.getRegionTiles(region, 6).filter(tile => tile.textOnly)).toEqual([])
    expect(overlay.getRegionTiles(region, 2).filter(tile => tile.textOnly).length).toBeGreaterThan(0)
  })

  it('places the same tile at each wrapped column at zoom 0', () => {
    const overlay = overlayWithSource(14)
    const tiles = overlay.getRegionTiles([0, 0, 1, 1], 0)

    expect(tiles.map(tile => [tile.column, tile.textOnly])).toEqual([
      [0, false],
      [-1, true],
      [1, true],
    ])
  })

  it('overzooms past the source maximum zoom', () => {
    const overlay = overlayWithSource(1)
    const tiles = overlay.getRegionTiles([0, 0.75, 0.25, 1], 3).filter(tile => !tile.textOnly)

    expect(tiles.map(tile => tile.key)).toEqual([bucketKey({ sourceId: 'base', x: 0, y: 0, z: 1, zoom: 3 })])
  })
})
