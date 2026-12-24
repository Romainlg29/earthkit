import { LRUCache, type Tile } from '3d-tiles-renderer'
import { describe, expect, it, vi } from 'vitest'

import { EarthTilesRenderer, type TileViewError } from '../src/tiles/EarthTilesRenderer.js'
import { UsedTiles, type TileCache } from '../src/tiles/UsedTiles.js'

const createTile = (): Tile => ({}) as Tile
const createCache = (tiles: readonly Tile[]) => {
  const cache = new LRUCache()

  for (const tile of tiles) cache.add(tile, () => {})

  return cache as unknown as LRUCache & TileCache
}
/** A selection as `TilesRenderer.update` runs it. */
const select = (used: UsedTiles, cache: LRUCache & TileCache, tiles: readonly Tile[]) => {
  used.clear()
  for (const tile of tiles) {
    used.add(tile)
    cache.markUsed(tile)
  }

  used.release(cache)
}

describe('UsedTiles', () => {
  it('leaves the cache with the tiles of the last selection in use', () => {
    const tiles = Array.from({ length: 40 }, createTile)
    const cache = createCache(tiles)
    const used = new UsedTiles()

    select(used, cache, tiles)
    for (let round = 1; round < 20; round++) {
      const selected = tiles.filter((_tile, index) => (index * 7 + round * 5) % 11 < 5)

      // The traversal marks a tile several times.
      select(used, cache, [...selected, ...selected])
      expect(used.size).toBe(selected.length)
      expect(tiles.filter(tile => cache.isUsed(tile))).toEqual(selected)
    }
  })

  it('lets go of the tiles of a selection that never ended', () => {
    const [first, second, third] = [createTile(), createTile(), createTile()]
    const cache = createCache([first, second, third])
    const used = new UsedTiles()

    select(used, cache, [first, third])
    used.clear()
    used.add(second)
    select(used, cache, [third])

    expect([first, second, third].map(tile => cache.isUsed(tile))).toEqual([false, false, true])
  })

  it('dates a tile when it was last used', () => {
    vi.useFakeTimers({ now: 1000 })
    const tile = createTile()
    const cache = createCache([tile])
    const used = new UsedTiles()

    select(used, cache, [tile])
    vi.setSystemTime(5000)
    select(used, cache, [])
    expect(cache.itemSet.get(tile)).toBe(5000)
    vi.useRealTimers()
  })
})

describe('EarthTilesRenderer hooks', () => {
  it('asks the plugins in order, then the renderer, and follows changes to them', () => {
    const tiles = new EarthTilesRenderer()
    const names = () => {
      const asked: unknown[] = []

      void tiles.invokeAllPlugins(plugin => void asked.push(plugin))

      return asked
    }
    const first = { name: 'first' }
    const second = { name: 'second' }

    expect(names()).toEqual([tiles])
    tiles.registerPlugin(first)
    tiles.registerPlugin(second)
    expect(names()).toEqual([first, second, tiles])
    tiles.unregisterPlugin(first)
    expect(names()).toEqual([second, tiles])
    expect(tiles.invokeOnePlugin(plugin => plugin === (second as unknown) && 'found')).toBe('found')
    expect(tiles.invokeOnePlugin(() => false)).toBeNull()
    tiles.dispose()
  })

  it('waits for what the plugins return', async () => {
    const tiles = new EarthTilesRenderer()

    tiles.registerPlugin({ name: 'first' })
    await expect(tiles.invokeAllPlugins(plugin => Promise.resolve(plugin === (tiles as unknown) ? 'renderer' : 'plugin'))).resolves.toEqual([
      'plugin',
      'renderer',
    ])
    expect(tiles.invokeAllPlugins(() => null)).toBeNull()
    tiles.dispose()
  })

  it('lets a plugin mask tiles', () => {
    const tiles = new EarthTilesRenderer()
    const target: TileViewError = { inView: false, error: 0, distanceFromCamera: Infinity }

    tiles.calculateTileViewError = (_tile, viewError) => {
      viewError.inView = true
      viewError.error = 3
      viewError.distanceFromCamera = 10
    }
    tiles.calculateTileViewErrorWithPlugin(createTile(), target)
    expect(target).toEqual({ inView: true, error: 3, distanceFromCamera: 10 })

    const mask = {
      name: 'mask',
      calculateTileViewError: (_tile: Tile, viewError: TileViewError) => {
        viewError.inView = false

        return true
      },
    }

    tiles.registerPlugin(mask)
    tiles.calculateTileViewErrorWithPlugin(createTile(), target)
    expect(target.inView).toBe(false)
    tiles.dispose()
  })
})
