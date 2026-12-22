import { describe, expect, it } from 'vitest'

import { isLayerInFront } from '../src/cloudLayerStack.js'

const layer = (sequence: number, altitudeMeters: number) => ({ sequence, baseMeters: () => altitudeMeters })

describe('isLayerInFront', () => {
  const layers = [layer(3, 1500), layer(1, 4500), layer(2, 9000)]
  const nearestFirst = (cameraHeightMeters: number): number[] =>
    [...layers].sort((first, second) => (isLayerInFront(first, second, cameraHeightMeters) ? -1 : 1)).map(({ baseMeters }) => baseMeters())

  it.each([
    [0, [1500, 4500, 9000]],
    [3000, [1500, 4500, 9000]],
    [6000, [4500, 1500, 9000]],
    [12_000, [9000, 4500, 1500]],
  ])('orders the layers for a camera at %i m', (cameraHeightMeters, expected) => {
    expect(nearestFirst(cameraHeightMeters)).toEqual(expected)
  })

  it('puts exactly one of two layers of the same altitude in front', () => {
    const first = layer(1, 2000)
    const second = layer(2, 2000)

    for (const height of [0, 5000]) expect(isLayerInFront(first, second, height)).not.toBe(isLayerInFront(second, first, height))
  })
})
