import { describe, expect, it } from 'vitest'

import { queryTilesWithBuildings } from '../src/vector/extrusions/buildingQueries.js'
import type { ExtrusionTile } from '../src/vector/extrusions/extrusionTiles.js'

/** A building tile at the antimeridian's western side, styled a zoom above its data. */
const request = { sourceId: 'base', x: 16383, y: 10, z: 14, zoom: 13, extrusions: true }
const standing = (changes: Partial<ExtrusionTile> = {}) => ({ request, drawn: true, extrusions: {}, ...changes }) as ExtrusionTile
/** A point in zoom 14 tile units. */
const at = (column: number, row: number) => ({ x: column / 2 ** 14, y: 1 - row / 2 ** 14 })

const buildingQueryTiles = (heldTiles: ExtrusionTile[], geometry: Array<{ x: number; y: number }>) => queryTilesWithBuildings([], { heldTiles }, geometry)

describe('queryTilesWithBuildings, standing buildings', () => {
  it('reads the drawn building tiles under the geometry, at the zoom they are drawn at', () => {
    const answer = { ...request, column: 16383, labelsOnly: false, buildings: 'only' }

    expect(buildingQueryTiles([standing()], [at(16383.5, 10.5)])).toEqual([answer])
    expect(buildingQueryTiles([standing()], [at(16382, 10.2), at(16383.2, 10.2), at(16383.2, 12)])).toEqual([answer])
    expect(buildingQueryTiles([standing()], [at(16382.5, 10.5)])).toEqual([])
    expect(buildingQueryTiles([standing()], [at(16383.5, 11.5)])).toEqual([])
    expect(buildingQueryTiles([standing({ drawn: false }), standing({ extrusions: null })], [at(16383.5, 10.5)])).toEqual([])
  })

  it('answers on the copy of the map an unwrapped geometry reaches', () => {
    expect(buildingQueryTiles([standing()], [at(-0.5, 10.5)]).map(tile => tile.column)).toEqual([-1])
    expect(buildingQueryTiles([standing()], [at(16383.5, 10.5), at(16384.5, 10.5)]).map(tile => tile.column)).toEqual([16383])
  })
})

describe('queryTilesWithBuildings, the ground', () => {
  it('leaves the buildings to the standing tiles, and to the ground when they are draped', () => {
    const ground = [{ sourceId: 'base', x: 8191, y: 5, z: 13, zoom: 13, column: 8191, labelsOnly: false }]
    const geometry = [at(16383.5, 10.5)]
    const buildings = buildingQueryTiles([standing()], geometry)

    expect(queryTilesWithBuildings(ground, { heldTiles: [standing()] }, geometry)).toEqual([{ ...ground[0], buildings: 'none' }, ...buildings])
    expect(queryTilesWithBuildings(ground, null, geometry)).toBe(ground)
  })
})
