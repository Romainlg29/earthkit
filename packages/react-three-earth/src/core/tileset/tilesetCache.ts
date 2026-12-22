import { LRUCache, TilesRenderer } from '3d-tiles-renderer'

/** 3DTilesRenderer's cache of loaded tiles, which unloads the ones not used when it is over its budget. */
export type TilesetCache = LRUCache

/** A cache for one tileset, unloading in the order 3DTilesRenderer's shared default does. */
export const createTilesetCache = (): TilesetCache => {
  const cache = new LRUCache()

  // The default cache holds the order; the function itself is not exported.
  cache.unloadPriorityCallback = new TilesRenderer().lruCache.unloadPriorityCallback

  return cache
}
