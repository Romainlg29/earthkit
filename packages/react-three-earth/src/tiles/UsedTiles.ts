import type { Tile } from '3d-tiles-renderer'

/** The parts of 3DTilesRenderer's `LRUCache` that follow which tiles are used. */
export interface TileCache {
  /** When each cached tile was last used, in milliseconds since the epoch. */
  itemSet: Map<Tile, number>
  markUnused(tile: Tile): void
}

/** The selection a tile was last used in, stamped on the tile. */
const USED_IN_SELECTION = Symbol('USED_IN_SELECTION')

type StampedTile = Tile & { [USED_IN_SELECTION]?: number }

/** Every renderer's selections count on the same numbers: tiles can move between two of them. */
let latestSelection = 0

/**
 * The tiles a selection uses, in place of the `Set` 3DTilesRenderer empties and fills again on each one: a set allocates
 * its table anew every time. The cache hears only of the tiles the selection stops using (`release`), once it ended, not
 * of every tile twice.
 *
 * @internal
 */
export class UsedTiles {
  protected selection = ++latestSelection
  protected tiles: (StampedTile | null)[] = []
  protected count = 0
  protected previousTiles: (StampedTile | null)[] = []
  protected previousCount = 0

  get size(): number {
    return this.count
  }

  /** @hot */
  add(tile: Tile): this {
    const stamped = tile as StampedTile

    if (stamped[USED_IN_SELECTION] !== this.selection) {
      stamped[USED_IN_SELECTION] = this.selection
      this.tiles[this.count++] = stamped
    }

    return this
  }

  /** 3DTilesRenderer marks every tile of the last selection unused here: `release` does, for those that are. */
  forEach(): void {}

  /** Starts a selection. The tiles of the last one are kept for `release`. @hot */
  clear(): void {
    // Two selections without a `release` between them (an error stopped the first): its tiles are still to be let go.
    for (let index = 0; index < this.previousCount; index++) {
      const tile = this.previousTiles[index]!

      this.previousTiles[index] = null
      if (tile[USED_IN_SELECTION] !== this.selection) this.tiles[this.count++] = tile
    }

    const { tiles, count } = this

    this.tiles = this.previousTiles
    this.count = 0
    this.previousTiles = tiles
    this.previousCount = count
    this.selection = ++latestSelection
  }

  /** Marks the tiles the last selection used and this one does not unused in the cache. Call it once the selection ended. @hot */
  release(cache: TileCache): void {
    for (let index = 0; index < this.previousCount; index++) {
      const tile = this.previousTiles[index]!

      this.previousTiles[index] = null
      if (tile[USED_IN_SELECTION] === this.selection) continue

      cache.markUnused(tile)
      // The cache dates a tile when it turns used, so one used for minutes would look the oldest.
      if (cache.itemSet.has(tile)) cache.itemSet.set(tile, Date.now())
    }

    this.previousCount = 0
  }
}
