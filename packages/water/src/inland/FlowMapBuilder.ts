import { buildFlowMap, FlowMapScratch, type FlowMapTarget, type FlowMapWater } from './flowField.js'

/** What a build is for. */
interface FlowMapJob {
  owner: object
  steps: Generator<void, void, void>
  onDone: () => void
}

/**
 * Builds flow maps on the main thread, a few milliseconds a frame, one after the other: a map takes some tens of
 * milliseconds, too long for one frame, and is needed only as the camera moves on.
 *
 * @internal
 */
export class FlowMapBuilder {
  /** The first is under way: one at a time, as they share the buffers. */
  protected jobs: FlowMapJob[] = []
  protected scratch: FlowMapScratch | null = null

  /** Whether builds are waiting or under way. */
  get busy(): boolean {
    return this.jobs.length > 0
  }

  /** Builds a map for `owner`, in place of the one it was waiting for. */
  add(owner: object, water: FlowMapWater, target: FlowMapTarget, onDone: () => void): void {
    this.scratch ??= new FlowMapScratch()
    this.cancel(owner)
    this.jobs.push({ owner, steps: buildFlowMap(water, target, this.scratch), onDone })
  }

  cancel(owner: object): void {
    this.jobs = this.jobs.filter(job => job.owner !== owner)
  }

  /** Works on the builds for about `budgetMilliseconds`. @hot */
  run(budgetMilliseconds: number): void {
    const end = performance.now() + budgetMilliseconds

    while (this.jobs.length > 0) {
      const job = this.jobs[0]!

      while (job.steps.next().done !== true) if (performance.now() >= end) return

      this.jobs.shift()
      job.onDone()
      if (performance.now() >= end) return
    }
  }

  dispose(): void {
    this.jobs = []
    this.scratch = null
  }
}
