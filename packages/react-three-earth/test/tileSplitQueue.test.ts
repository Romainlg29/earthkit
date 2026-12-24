import { Object3D } from 'three'
import { describe, expect, it } from 'vitest'

import { TileSplitQueue } from '../src/tiles/imagery/TileSplitQueue.js'

/** A queue whose splits each take `splitMilliseconds` of a fake clock. */
const queueOf = (splitMilliseconds: number) => {
  let clock = 0
  const split: object[] = []
  const queue = new TileSplitQueue(
    (_scene, tile) => {
      clock += splitMilliseconds
      split.push(tile)
    },
    () => clock,
  )

  return { queue, split }
}

describe('TileSplitQueue', () => {
  const scene = new Object3D()
  const tiles = [{}, {}, {}, {}, {}]

  it('splits at once while the first view loads', () => {
    const { queue, split } = queueOf(6)

    for (const tile of tiles) expect(queue.add(scene, tile)).toBe(false)

    expect(split).toEqual(tiles)
    expect(queue.run()).toBe(false)
  })

  it('then splits a few milliseconds a frame, one at least, oldest first', () => {
    for (const [milliseconds, perFrame] of [
      [6, 1],
      [2, 2],
    ] as const) {
      const { queue, split } = queueOf(milliseconds)

      queue.defer()
      for (const tile of tiles) expect(queue.add(scene, tile)).toBe(true)

      expect(split).toHaveLength(0)
      expect(queue.size).toBe(5)
      expect(queue.run()).toBe(true)
      expect(split).toHaveLength(perFrame)
      while (queue.run());

      expect(split.every((tile, index) => tile === tiles[index])).toBe(true)
      expect(split).toHaveLength(5)
    }
  })

  it('leaves out a tile unloaded while it waited', () => {
    const { queue, split } = queueOf(1)

    queue.defer()
    queue.add(scene, tiles[0]!)
    queue.add(scene, tiles[1]!)
    queue.remove(tiles[0]!)
    queue.run()
    expect(split).toHaveLength(1)
    expect(split[0]).toBe(tiles[1])
  })
})
