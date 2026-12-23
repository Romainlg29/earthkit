import { describe, expect, it } from 'vitest'

import { FrameBudgetQueue } from '../src/tiles/FrameBudgetQueue.js'

/** A queue whose jobs each take `jobMilliseconds` of a fake clock, run by hand a frame at a time. */
const queueOf = (jobs: number, jobMilliseconds: number) => {
  let clock = 0
  const queue = new FrameBudgetQueue(() => clock)
  const started: number[] = []

  queue.maxJobs = 5
  queue.autoUpdate = false
  const run = ({ job }: { job: number }): Promise<void> => {
    clock += jobMilliseconds
    started.push(job)

    return Promise.resolve()
  }

  for (let job = 0; job < jobs; job++) void queue.add({ job }, run)

  /** Runs one frame, then lets its jobs end; returns how many it started. */
  const frame = async (): Promise<number> => {
    const before = started.length

    queue.tryRunJobs()
    await new Promise<void>(resolve => {
      setTimeout(resolve)
    })

    return started.length - before
  }

  return { queue, frame, started }
}

describe('FrameBudgetQueue', () => {
  it('starts no more tiles in a frame once its budget has passed, fewer when the camera may move', async () => {
    const { queue, frame } = queueOf(12, 3)

    expect(await frame()).toBe(4)
    queue.startMoving()
    expect(await frame()).toBe(2)
    expect(queue.maxJobs).toBe(5)
  })

  it('starts one a frame however slow, and as many as the queue allows when quick', async () => {
    const slow = queueOf(3, 40)

    expect(await slow.frame()).toBe(1)
    expect(await slow.frame()).toBe(1)
    expect(await queueOf(12, 0).frame()).toBe(5)
  })

  it('runs every tile, and loses none', async () => {
    const { frame, started } = queueOf(12, 3)

    for (let index = 0; index < 6; index++) await frame()

    expect([...started].sort((first, second) => first - second)).toEqual(Array.from({ length: 12 }, (_value, job) => job))
  })
})
