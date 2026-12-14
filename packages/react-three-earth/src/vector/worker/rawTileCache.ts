import { tileOverlaps, type MercatorRectangle } from './rectangles.js'
import type { RasterTileProvider, VectorTileLike, VectorTileProvider } from './tileProviders.js'

/** Raw tiles kept for reuse (overzoomed levels and neighbouring regions read the same tile). */
const RAW_TILE_CACHE_SIZE = 128
/** Compressed raster tiles kept in the worker, so a style change decodes them again without fetching. */
const RAW_RASTER_CACHE_BYTES = 64 * 1024 * 1024
/** Tiles listed as fetched this session, at most: `invalidate` revalidates those in its rectangles. */
const FETCHED_TILE_LIST_SIZE = 4096

/** A tile of a source. */
export interface SourceTile {
  sourceId: string
  x: number
  y: number
  z: number
}

interface RawTileEntry {
  x: number
  y: number
  z: number
  promise: Promise<VectorTileLike | null>
  waiters: number
  controller: AbortController
}

interface RawRasterEntry {
  x: number
  y: number
  z: number
  bytes: Uint8Array
}

const tileKey = ({ sourceId, x, y, z }: SourceTile): string => `${sourceId}/${z}/${x}/${y}`

/**
 * The tiles a style worker fetched: decoded vector tiles shared by concurrent requests, compressed raster tiles within a
 * byte budget, and which tiles the browser may cache, so `invalidate` refetches them past its HTTP cache.
 */
export class RawTileCache {
  protected readonly fetchers: ReadonlyMap<string, VectorTileProvider>
  /** Decoded vector tiles by `source/z/x/y`, least recently used first. */
  protected readonly decodedTiles = new Map<string, RawTileEntry>()
  /** Compressed raster and raster-dem tiles by `source/z/x/y`, least recently used first. */
  protected readonly rawRasterTiles = new Map<string, RawRasterEntry>()
  protected rawRasterBytes = 0
  /** Bumped by `invalidate` and `dropSource`: a fetch that started before is not cached. */
  protected rawRasterGeneration = 0
  /** Sources whose undecodable tiles were already reported. */
  protected readonly reportedRasterSources = new Set<string>()
  /** Tiles fetched this session, oldest first (at most 4096), so `invalidate` knows which the browser may cache. */
  protected readonly fetchedTiles = new Map<string, { x: number; y: number; z: number }>()
  /**
   * Fetched tiles in invalidated areas: their next fetch uses `cache: 'no-cache'`, once, so the browser's HTTP
   * cache cannot hand back the tile from before the change.
   */
  protected readonly revalidatedTiles = new Set<string>()

  /** `fetchers`: the processor's tile providers by source id, read live. */
  constructor(fetchers: ReadonlyMap<string, VectorTileProvider>) {
    this.fetchers = fetchers
  }

  /** Fetches and decodes a tile once, shared by concurrent requests; aborted only when every waiter is. */
  getTile(tile: SourceTile, signal?: AbortSignal): Promise<VectorTileLike | null> {
    const fetcher = this.fetchers.get(tile.sourceId)

    if (fetcher === undefined) return Promise.resolve(null)

    const key = tileKey(tile)
    const shared = this.rawTileEntry(key, tile, fetcher)

    shared.waiters++
    const onAbort = () => {
      shared.waiters--
      if (shared.waiters === 0) {
        shared.controller.abort(signal?.reason)
        if (this.decodedTiles.get(key) === shared) this.decodedTiles.delete(key)
      }
    }

    signal?.addEventListener('abort', onAbort, { once: true })

    return shared.promise.finally(() => {
      if (signal?.aborted !== true) {
        signal?.removeEventListener('abort', onAbort)
        shared.waiters--
      }
    })
  }

  /** The cached entry of a tile, most recently used now, or a new one whose load starts now. */
  protected rawTileEntry(key: string, { x, y, z }: SourceTile, fetcher: VectorTileProvider): RawTileEntry {
    const entry = this.decodedTiles.get(key)

    if (entry !== undefined) {
      // Most recently used last.
      this.decodedTiles.delete(key)
      this.decodedTiles.set(key, entry)

      return entry
    }

    const controller = new AbortController()
    const revalidate = this.revalidatedTiles.delete(key)
    const created: RawTileEntry = { x, y, z, controller, waiters: 0, promise: fetcher.loadTile(x, y, z, { signal: controller.signal, revalidate }) }

    created.promise.catch(() => {
      if (revalidate) this.revalidatedTiles.add(key) // an aborted or failed refetch must not use up the revalidation

      if (this.decodedTiles.get(key) === created) this.decodedTiles.delete(key) // retry next time
    })
    this.decodedTiles.set(key, created)
    this.listFetched(key, x, y, z)
    this.trimRawTiles()

    return created
  }

  /** Drops the least recently used tiles past `RAW_TILE_CACHE_SIZE`, keeping those still awaited. */
  protected trimRawTiles(): void {
    if (this.decodedTiles.size <= RAW_TILE_CACHE_SIZE) return

    for (const [oldKey, old] of this.decodedTiles) {
      if (this.decodedTiles.size <= RAW_TILE_CACHE_SIZE) break

      if (old.waiters === 0) this.decodedTiles.delete(oldKey)
    }
  }

  /** Lists a tile as fetched, most recent last, so an `invalidate` makes its next request revalidate it. */
  protected listFetched(key: string, x: number, y: number, z: number): void {
    this.fetchedTiles.delete(key)
    this.fetchedTiles.set(key, { x, y, z })
    if (this.fetchedTiles.size > FETCHED_TILE_LIST_SIZE) this.fetchedTiles.delete(this.fetchedTiles.keys().next().value!)
  }

  /** The compressed bytes of a raster tile, from the cache or fetched; null for a missing tile. */
  async getRasterBytes(tile: SourceTile, fetcher: RasterTileProvider, signal?: AbortSignal): Promise<Uint8Array | null> {
    const key = tileKey(tile)
    const revalidate = this.revalidatedTiles.delete(key)
    const cached = revalidate ? undefined : this.rawRasterTiles.get(key)

    if (cached !== undefined) {
      this.rememberRaster(key, cached) // most recently used

      return cached.bytes
    }

    const { x, y, z } = tile

    // Listed before the fetch, so an `invalidate` meanwhile makes the next request revalidate it.
    this.listFetched(key, x, y, z)
    const generation = this.rawRasterGeneration
    let bytes: Uint8Array | null

    try {
      bytes = await fetcher.fetchTile(x, y, z, { signal, revalidate })
    } catch (error) {
      if (revalidate) this.revalidatedTiles.add(key) // an aborted or failed refetch must not use up the revalidation

      throw error
    }

    // Kept only when nothing was invalidated or removed meanwhile: these bytes may predate the change.
    if (bytes !== null && generation === this.rawRasterGeneration && this.fetchers.get(tile.sourceId) === fetcher) {
      this.rememberRaster(key, { x, y, z, bytes })
    }

    return bytes
  }

  /** Whether an undecodable tile of the source is the first since it loaded: only that one is reported. */
  firstUndecodableTile(sourceId: string): boolean {
    if (this.reportedRasterSources.has(sourceId)) return false

    this.reportedRasterSources.add(sourceId)

    return true
  }

  /** Forgets the decoded tiles of a source. */
  dropSource(sourceId: string): void {
    const ofSource = (key: string) => key.startsWith(`${sourceId}/`) && key.slice(sourceId.length + 1).split('/').length === 3

    for (const key of this.decodedTiles.keys()) if (ofSource(key)) this.decodedTiles.delete(key)

    for (const key of this.rawRasterTiles.keys()) if (ofSource(key)) this.forgetRaster(key)

    this.rawRasterGeneration++
    this.reportedRasterSources.delete(sourceId)
  }

  /**
   * Forgets raw tiles overlapping the rectangles (`null`: every tile), so the next request fetches them again.
   * Requests already waiting on a forgotten tile still get it.
   */
  invalidate(rectangles: readonly MercatorRectangle[] | null): void {
    for (const [key, tile] of this.fetchedTiles) if (tileOverlaps(tile.x, tile.y, tile.z, rectangles)) this.revalidatedTiles.add(key)

    for (const fetcher of this.fetchers.values()) fetcher.invalidate?.()

    for (const [key, entry] of this.decodedTiles) {
      if (tileOverlaps(entry.x, entry.y, entry.z, rectangles)) this.decodedTiles.delete(key)
    }

    for (const [key, entry] of this.rawRasterTiles) if (tileOverlaps(entry.x, entry.y, entry.z, rectangles)) this.forgetRaster(key)

    this.rawRasterGeneration++
  }

  protected forgetRaster(key: string): void {
    const entry = this.rawRasterTiles.get(key)

    if (entry === undefined) return

    this.rawRasterBytes -= entry.bytes.byteLength
    this.rawRasterTiles.delete(key)
  }

  protected rememberRaster(key: string, entry: RawRasterEntry): void {
    this.forgetRaster(key)
    this.rawRasterTiles.set(key, entry)
    this.rawRasterBytes += entry.bytes.byteLength
    for (const oldest of this.rawRasterTiles.keys()) {
      if (this.rawRasterBytes <= RAW_RASTER_CACHE_BYTES) break

      this.forgetRaster(oldest)
    }
  }
}
