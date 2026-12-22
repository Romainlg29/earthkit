import { describe, expect, it } from 'vitest'

import { splitBuildingQueryTiles } from '../src/vector/extrusions/buildingQueries.js'
import type { MapStyleSummary } from '../src/vector/worker/types.js'

const summary = (maximumZoom: number) => ({ sources: [{ id: 'base', type: 'vector', minimumZoom: 0, maximumZoom }] }) as unknown as MapStyleSummary
/** A point in zoom 14 tile units. */
const at = (column: number, row: number) => [{ x: column / 2 ** 14, y: 1 - row / 2 ** 14 }]

describe('splitBuildingQueryTiles', () => {
  const tile = { sourceId: 'base', x: 8191, y: 5, z: 13, zoom: 13, column: -1, labelsOnly: false }

  it('looks buildings up in the zoom 14 tile they are drawn from, everything else where the ground is drawn', () => {
    expect(splitBuildingQueryTiles([tile], summary(14), at(-0.5, 10.5))).toEqual([
      { ...tile, buildings: 'none' },
      { ...tile, x: 16383, y: 10, z: 14, column: -1, buildings: 'only' },
    ])
  })

  it('leaves alone what is drawn as it is read: other zooms, sources without zoom 14, the ring read for labels', () => {
    for (const [drawn, maximumZoom] of [
      [tile, 13],
      [{ ...tile, labelsOnly: true }, 14],
      [{ ...tile, z: 14 }, 14],
      [{ ...tile, z: 12 }, 14],
    ] as const) {
      expect(splitBuildingQueryTiles([drawn], summary(maximumZoom), at(-0.5, 10.5))).toEqual([drawn])
    }
  })
})
