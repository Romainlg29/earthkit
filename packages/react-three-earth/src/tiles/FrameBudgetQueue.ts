import { PriorityQueue } from '3d-tiles-renderer/core'

/** How long parsing tiles may hold a frame while the first view loads, milliseconds: nothing moves yet, so sooner is better. */
const FIRST_LOAD_BUDGET_MILLISECONDS = 12
/** And once it has: with a frame's own work, the camera still moves at 60 frames per second. */
const MOVING_BUDGET_MILLISECONDS = 4

/**
 * 3DTilesRenderer's queue of tiles to parse, which starts no more of them in a frame once `budgetMilliseconds` have passed:
 * its own starts up to five, and each may take milliseconds (past the source's last level a tile is cut out of its
 * parent's mesh on the main thread), so turning the camera dropped frames. One always starts, so a slow device keeps loading.
 *
 * @internal
 */
export class FrameBudgetQueue extends PriorityQueue {
  budgetMilliseconds = FIRST_LOAD_BUDGET_MILLISECONDS
  protected readonly now: () => number

  constructor(now: () => number = () => performance.now()) {
    super()
    this.now = now
  }

  /** The first view has loaded: from now on the camera may be moving. */
  startMoving(): void {
    this.budgetMilliseconds = MOVING_BUDGET_MILLISECONDS
  }

  override tryRunJobs(): void {
    const queue = this as unknown as { currJobs: number; items: readonly unknown[] }
    const { maxJobs } = this
    const start = this.now()

    // One at a time through the queue's own method. The rest waits: each job that ends schedules the next run.
    for (let started = 0; started < maxJobs && queue.items.length > 0 && queue.currJobs < maxJobs; started++) {
      this.maxJobs = queue.currJobs + 1
      try {
        super.tryRunJobs()
      } finally {
        this.maxJobs = maxJobs
      }

      if (this.now() - start >= this.budgetMilliseconds) return
    }
  }
}
