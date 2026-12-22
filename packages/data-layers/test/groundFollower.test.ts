import type { Earth, GeographicLines } from '@earthkit/globe'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { GroundFollower } from '../src/GroundWatch.js'
import { FlowLines } from '../src/index.js'

afterEach(() => vi.restoreAllMocks())

describe('GroundFollower', () => {
  it('places a few milliseconds of items per frame, and takes a change met on the way after the last of them', () => {
    let now = 0
    const placed: number[] = []
    const terrain = { visibleTilesVersion: 1 }
    const earth = { terrain, requestFrame: vi.fn() }
    // A millisecond each: four per frame.
    const follower = new GroundFollower(index => {
      placed.push(index)
      now++
    })
    const frame = () => {
      placed.length = 0
      follower.update(earth as unknown as Earth, 1, 6)

      return [...placed]
    }

    vi.spyOn(performance, 'now').mockImplementation(() => now)
    expect(frame()).toEqual([0, 1, 2, 3])
    expect(earth.requestFrame).toHaveBeenCalledTimes(1)
    terrain.visibleTilesVersion++
    expect(frame()).toEqual([4, 5])
    expect(earth.requestFrame).toHaveBeenCalledTimes(2)
    expect(frame()).toEqual([0, 1, 2, 3])
    follower.placedAll()
    earth.requestFrame.mockClear()
    // Nothing changed: at rest.
    expect(frame()).toEqual([])
    expect(earth.requestFrame).not.toHaveBeenCalled()
  })
})

describe('FlowLines on loading terrain', () => {
  it('lifts each line in its place, with no line added', () => {
    const terrain = { height: 100, sampleElevation: () => terrain.height }
    const line = (longitude: number) => ({ coordinates: [[longitude, 0] as const, [longitude + 0.01, 0] as const] })
    // The one in the middle is a single point: nothing to draw.
    const flows = new FlowLines({ lines: [line(1), { coordinates: [[2, 0]] }, line(3)] })
    const internals = flows as unknown as { earth: unknown; lines: GeographicLines; layAll(): void; layLine(index: number): void }

    internals.earth = { terrain, requestFrame: () => {} }
    internals.layAll()
    const append = vi.spyOn(internals.lines, 'append')

    expect(internals.lines.segmentCount).toBe(2)
    terrain.height = 300
    for (const index of [0, 1, 2]) internals.layLine(index)

    expect(append.mock.calls.map(([, vertex]) => vertex.heightMeters)).toEqual([305, 305, 305, 305])
    expect(internals.lines.segmentCount).toBe(2)
  })
})
