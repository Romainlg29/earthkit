import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createLeasedTile, holdTile, refreshTiles, releaseLeases, type LeasedTile, type LeasedTilesOwner } from '../src/vector/leasedTiles.js'
import { RefCountedCache } from '../src/vector/RefCountedCache.js'
import type { TileBucket, TileRequest } from '../src/vector/worker/types.js'

const REQUEST: TileRequest = { sourceId: 'base', x: 1, y: 2, z: 3, zoom: 3 }

/** Tiles over a cache whose first `failures` loads fail; `placed` notes what the tile was given, `loads` when it was asked for. */
const setUp = (failures: number) => {
  const placed: Array<TileBucket | null> = []
  const loads: number[] = []
  const bucket = {} as TileBucket
  const cache = new RefCountedCache<{ bucket: TileBucket }>({
    load: () => {
      loads.push(Date.now())

      return loads.length <= failures ? Promise.reject(new Error('answered 503')) : Promise.resolve({ bucket })
    },
    dispose: () => {},
  })
  const owner: LeasedTilesOwner<LeasedTile> = {
    tiles: new Map(),
    acquire: () => cache.acquire('tile'),
    place: (_tile, arrived) => void placed.push(arrived),
    content: 'buildings',
    advice: 'the tile decodes',
  }
  const tile = createLeasedTile('tile', REQUEST, owner.acquire(REQUEST))

  holdTile(owner, tile)

  return { owner, tile, placed, loads, bucket, cache }
}

describe('a tile of labels or buildings whose download fails', () => {
  beforeEach(() => void vi.useFakeTimers({ now: 0 }))
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('is asked for again, and stays loading until it arrives', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { placed, loads, bucket } = setUp(2)

    await vi.advanceTimersByTimeAsync(2000)
    expect(placed).toEqual([])
    await vi.advanceTimersByTimeAsync(1000)
    expect(placed).toEqual([bucket])
    expect(loads).toEqual([0, 500, 2500])
    expect(warn).not.toHaveBeenCalled()
  })

  it('stays empty with one warning after three more tries', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { placed, loads } = setUp(Infinity)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(placed).toEqual([null])
    expect(loads).toHaveLength(4)
    expect(warn).toHaveBeenCalledOnce()
  })

  it('takes a refresh that arrives while it waits, once', async () => {
    const { owner, placed, loads, bucket, cache } = setUp(1)

    await vi.advanceTimersByTimeAsync(100)
    cache.discard('tile')
    refreshTiles(owner, () => true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(placed).toEqual([bucket])
    expect(loads).toEqual([0, 100])
  })

  it('is still asked for again when a refresh fails while it waits', async () => {
    const { owner, placed, loads, bucket, cache } = setUp(2)

    await vi.advanceTimersByTimeAsync(100)
    cache.discard('tile')
    refreshTiles(owner, () => true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(placed).toEqual([bucket])
    expect(loads).toEqual([0, 100, 500])
  })

  it('is left alone once it is out of view', async () => {
    const { owner, tile, placed, loads, cache } = setUp(Infinity)

    await vi.advanceTimersByTimeAsync(100)
    owner.tiles.delete('tile')
    releaseLeases(tile)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(placed).toEqual([])
    expect(loads).toHaveLength(1)
    expect(cache.size).toBe(0)
  })
})
