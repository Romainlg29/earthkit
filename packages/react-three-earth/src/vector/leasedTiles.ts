import type { Lease } from './RefCountedCache.js'
import type { TileBucket, TileRequest } from './worker/types.js'

/** A tile drawn from a processed bucket it holds a lease on: the labels' and the buildings'. */
export interface LeasedTile {
  key: string
  request: TileRequest
  /** Normalised Web Mercator range of the data tile, for overlap tests. */
  left: number
  top: number
  right: number
  bottom: number
  lease: Lease<{ bucket: TileBucket }>
  /** A fresher copy being processed after a style, data or feature-state change; replaces `lease` when it arrives. */
  refresh: Lease<{ bucket: TileBucket }> | null
}

/** What a set of leased tiles does with their buckets. */
export interface LeasedTilesOwner<Tile extends LeasedTile> {
  readonly tiles: Map<string, Tile>
  acquire(request: TileRequest): Lease<{ bucket: TileBucket }>
  /** Puts a tile's (new) bucket in place, or nothing (null) after a failure. */
  place(tile: Tile, bucket: TileBucket | null): void
  /** What the tiles hold and what to check when one fails, for the warning: `labels`, `the tile decodes`. */
  readonly content: string
  readonly advice: string
}

/** A tile's fields with nothing loaded yet, waiting for `lease`. */
export const createLeasedTile = (key: string, request: TileRequest, lease: Lease<{ bucket: TileBucket }>): LeasedTile => {
  const count = 2 ** request.z

  return {
    key,
    request,
    left: request.x / count,
    top: request.y / count,
    right: (request.x + 1) / count,
    bottom: (request.y + 1) / count,
    lease,
    refresh: null,
  }
}

/** How long a tile that failed waits before each new try. It counts as loading meanwhile, so what it replaces stays drawn. */
const RETRY_DELAYS_MILLISECONDS = [500, 2000, 5000]

/** Holds a new tile and places its bucket when it arrives, unless the tile left or a refresh finished first. */
export const holdTile = <Tile extends LeasedTile>(owner: LeasedTilesOwner<Tile>, tile: Tile): void => {
  owner.tiles.set(tile.key, tile)
  waitForBucket(owner, tile, 0)
}

const waitForBucket = <Tile extends LeasedTile>(owner: LeasedTilesOwner<Tile>, tile: Tile, failures: number): void => {
  const { key, lease, request } = tile
  const isCurrent = () => owner.tiles.get(key) === tile && tile.lease === lease

  lease.promise.then(
    ({ bucket }) => {
      if (isCurrent()) owner.place(tile, bucket)
    },
    error => {
      if (!isCurrent() || (error as Error | undefined)?.name === 'AbortError') return

      const delay = RETRY_DELAYS_MILLISECONDS[failures]

      if (delay !== undefined) {
        setTimeout(() => {
          if (!isCurrent()) return

          // Let go first: the cache keeps a failed tile as long as something holds it.
          lease.release()
          tile.lease = owner.acquire(request)
          waitForBucket(owner, tile, failures + 1)
        }, delay)

        return
      }

      // It shows nothing from here on; it is asked for again once the camera leaves and comes back.
      console.warn(
        `MapStyleSource: ${owner.content} of tile ${request.z}/${request.x}/${request.y} could not be processed (${(error as Error).message}). Check that ${owner.advice}; the tile is retried when it comes back into view.`,
      )
      owner.place(tile, null)
    },
  )
}

/** Processes again the held tiles `matches` selects. Each keeps what it draws until the new bucket arrives, or if it fails. */
export const refreshTiles = <Tile extends LeasedTile>(owner: LeasedTilesOwner<Tile>, matches: (request: TileRequest) => boolean): void => {
  for (const tile of owner.tiles.values()) {
    if (!matches(tile.request)) continue

    tile.refresh?.release()
    const refresh = owner.acquire(tile.request)

    tile.refresh = refresh
    refresh.promise.then(
      ({ bucket }) => {
        if (tile.refresh !== refresh || owner.tiles.get(tile.key) !== tile) return

        tile.lease.release()
        tile.lease = refresh
        tile.refresh = null
        owner.place(tile, bucket)
      },
      () => {
        if (tile.refresh === refresh) tile.refresh = null

        refresh.release()
      },
    )
  }
}

/** Ends a tile's leases, on what it draws and on a refresh under way. */
export const releaseLeases = (tile: LeasedTile): void => {
  tile.lease.release()
  tile.refresh?.release()
  tile.refresh = null
}

/**
 * Whether two data tiles cover some ground in common (their edges touching does not count).
 *
 * @hot
 */
export const tilesOverlap = (first: LeasedTile, second: LeasedTile): boolean => {
  return first.left < second.right && second.left < first.right && first.top < second.bottom && second.top < first.bottom
}
