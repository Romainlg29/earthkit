import type { Object3D } from 'three'

/** How long splitting tiles may hold a frame, milliseconds: with a frame's own work, the camera still moves at 60 a second. */
const SPLIT_BUDGET_MILLISECONDS = 4

/**
 * Tiles waiting to be split for their imagery's detail. 3DTilesRenderer cuts each into four as it finishes loading (its own
 * clipper took about 6 ms of main thread on a desktop; `TileSplitClipper` 5 to 11 times less), so tiles that finished together
 * dropped frames as the camera turned. Once `defer` was called they wait here, drawn whole, and split a few milliseconds a
 * frame: one always does, so a slow device keeps up.
 *
 * @internal
 */
export class TileSplitQueue {
  protected readonly split: (scene: Object3D, tile: object) => void
  protected readonly now: () => number
  protected readonly waiting = new Map<object, Object3D>()
  protected deferring = false

  constructor(split: (scene: Object3D, tile: object) => void, now: () => number = () => performance.now()) {
    this.split = split
    this.now = now
  }

  /** How many tiles wait. */
  get size(): number {
    return this.waiting.size
  }

  /** The first view has loaded: from now on tiles wait their turn. Before, nothing moves, and sooner is better. */
  defer(): void {
    this.deferring = true
  }

  /** Splits the tile now, or keeps it for a later `run`: true when it waits. */
  add(scene: Object3D, tile: object): boolean {
    if (!this.deferring) {
      this.split(scene, tile)

      return false
    }

    this.waiting.set(tile, scene)

    return true
  }

  /** Forgets a tile that was unloaded. */
  remove(tile: object): void {
    this.waiting.delete(tile)
  }

  /** Splits waiting tiles within the frame's budget, oldest first; true if any was waiting. Call once a frame. */
  run(): boolean {
    if (this.waiting.size === 0) return false

    const start = this.now()

    for (const [tile, scene] of this.waiting) {
      this.waiting.delete(tile)
      this.split(scene, tile)
      if (this.now() - start >= SPLIT_BUDGET_MILLISECONDS) break
    }

    return true
  }
}
