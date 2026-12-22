import { describe, expect, it } from 'vitest'

import { sampleEditedHeightMeters, TerrainEditSet, type TerrainEdit } from '../src/index.js'

// The same cases as the airport game's Rust sampler (crates/core/src/terrain.rs), which computes the same bits from the
// same east and north (`editedHeightMeters` uses no transcendental function).
const SQUARE: [number, number][] = [
  [-50, -50],
  [50, -50],
  [50, 50],
  [-50, 50],
]
const DEGREES = Math.PI / 180

const editSet = (...edits: TerrainEdit[]): TerrainEditSet => new TerrainEditSet({ origin: [6.5, 45.9], edits })

const flatten = (heightMeters: number, blendWidthMeters: number): TerrainEdit => ({ type: 'flatten', ring: SQUARE, heightMeters, blendWidthMeters })
const bump: TerrainEdit = {
  type: 'heightDeltas',
  southWest: [0, 0],
  spacingMeters: 10,
  columns: 3,
  rows: 3,
  deltasMeters: [0, 0, 0, 0, 4, 0, 0, 0, 0],
}

describe('terrain edits', () => {
  it('levels inside a flatten, blends across its band and leaves the rest', () => {
    const edits = editSet(flatten(120, 20))

    expect(edits.editedHeightMeters(100, 0, 0)).toBeCloseTo(120, 9)
    expect(edits.editedHeightMeters(100, 50, 0)).toBeCloseTo(120, 9)
    expect(edits.editedHeightMeters(100, 60, 0)).toBeCloseTo(110, 9)
    expect(edits.editedHeightMeters(100, 70, 0)).toBe(100)
    expect(edits.editedHeightMeters(100, 500, 0)).toBe(100)
  })

  it('levels every edge without a blend band', () => {
    const edits = editSet(flatten(7, 0))

    for (const [east, north] of [
      [50, 0],
      [-50, 0],
      [0, 50],
      [0, -50],
      [50, 50],
      [-50, -50],
    ] as const) {
      expect(edits.editedHeightMeters(0, east, north)).toBe(7)
    }

    expect(edits.editedHeightMeters(0, 50.001, 0)).toBe(0)
  })

  it('gives the same surface for open, closed and clockwise rings', () => {
    const open = editSet(flatten(5, 10))
    const closed = editSet({ type: 'flatten', ring: [SQUARE[0]!, SQUARE[3]!, SQUARE[2]!, SQUARE[1]!, SQUARE[0]!], heightMeters: 5, blendWidthMeters: 10 })

    for (const [east, north] of [
      [0, 0],
      [55, 3],
      [-58, 58],
    ] as const) {
      expect(closed.editedHeightMeters(0, east, north)).toBe(open.editedHeightMeters(0, east, north))
    }
  })

  it('applies edits in the order they were made', () => {
    expect(editSet(flatten(30, 0), bump).editedHeightMeters(0, 10, 10)).toBe(34)
    expect(editSet(bump, flatten(30, 0)).editedHeightMeters(0, 10, 10)).toBe(30)
  })

  it('adds deltas bilinearly, and nothing outside the grid', () => {
    const edits = editSet(bump)

    expect(edits.editedHeightMeters(50, 10, 10)).toBe(54)
    expect(edits.editedHeightMeters(50, 5, 10)).toBe(52)
    expect(edits.editedHeightMeters(50, 5, 5)).toBe(51)
    expect(edits.editedHeightMeters(50, 20, 20)).toBe(50)
    expect(edits.editedHeightMeters(50, -1, 10)).toBe(50)
  })

  it('never overshoots the target or the source across the band', () => {
    for (let step = 0; step <= 200; step++) {
      const east = 40 + step * 0.2
      const height = editSet(flatten(10, 25)).editedHeightMeters(-3, east, 7)

      expect(height).toBeGreaterThanOrEqual(-3)
      expect(height).toBeLessThanOrEqual(10)
    }
  })
})

describe('terrain edit sets', () => {
  it('refuses invalid edits with the fix', () => {
    expect(() => editSet({ type: 'flatten', ring: SQUARE.slice(0, 2), heightMeters: 0, blendWidthMeters: 0 })).toThrow(/enclose an area/)
    expect(() =>
      editSet({
        type: 'flatten',
        ring: [
          [0, 0],
          [1, 1],
          [2, 2],
        ],
        heightMeters: 0,
        blendWidthMeters: 0,
      }),
    ).toThrow(/not all on one line/)
    expect(() => editSet(flatten(Number.NaN, 0))).toThrow(/finite/)
    expect(() => editSet(flatten(0, -1))).toThrow(/0 or more/)
    expect(() => editSet({ ...bump, spacingMeters: 0 } as TerrainEdit)).toThrow(/above 0/)
    expect(() => editSet({ ...bump, deltasMeters: [0, 0, 0] } as TerrainEdit)).toThrow(/columns × rows/)
    expect(() => editSet({ ...bump, deltasMeters: [1, 0, 0, 0, 4, 0, 0, 0, 0] } as TerrainEdit)).toThrow(/outer ring of deltasMeters to 0/)
    expect(() => new TerrainEditSet({ origin: [0, 89], edits: [] })).toThrow(/±85/)
  })

  it('maps positions to the local frame and samples them through the geographic bounds', () => {
    const edits = editSet(flatten(500, 20))
    const origin = { longitude: 6.5 * DEGREES, latitude: 45.9 * DEGREES }
    const local = edits.toLocal(origin.longitude, origin.latitude, { eastMeters: 1, northMeters: 1 })

    expect(local.eastMeters).toBeCloseTo(0, 6)
    expect(local.northMeters).toBeCloseTo(0, 6)
    // 40 m north of the origin: about 40 / 6 367 000 radians of latitude.
    const north = edits.toLocal(origin.longitude, origin.latitude + 40 / 6_367_400, { eastMeters: 0, northMeters: 0 })

    expect(north.northMeters).toBeCloseTo(40, 0)
    expect(Math.abs(north.eastMeters)).toBeLessThan(1e-3)
    expect(sampleEditedHeightMeters(300, [edits], origin.longitude, origin.latitude)).toBeCloseTo(500, 6)
    // The band ends 70 m from the origin: 1 km away is outside the bounds and untouched.
    expect(edits.covers(origin.longitude, origin.latitude + 1000 / 6_367_400)).toBe(false)
    expect(sampleEditedHeightMeters(300, [edits], origin.longitude, origin.latitude + 1000 / 6_367_400)).toBe(300)
    // The bounds hold the whole band.
    expect(edits.covers(origin.longitude, origin.latitude + 69 / 6_367_400)).toBe(true)
  })

  it('maps longitude and latitude to the same east and north bits as before (golden values for ports)', () => {
    // V8's fdlibm sin, cos and atan2. A port matches these only with an fdlibm port (in Rust, the libm crate).
    const courchevel = new TerrainEditSet({ origin: [6.6345, 45.3925], edits: [] })
    const golden: Array<[number, number, number, number]> = [
      [6.6345, 45.3925, 0, 0],
      [6.65, 45.4, 1213.592621109086, 833.6632736856218],
      [6.62, 45.38, -1135.696789662935, -1389.1392514178333],
      [6.6345, 45.41, -8.637357495899778e-11, 1944.9433009414429],
    ]

    for (const [longitude, latitude, eastMeters, northMeters] of golden) {
      expect(courchevel.toLocal(longitude * DEGREES, latitude * DEGREES, { eastMeters: NaN, northMeters: NaN })).toEqual({ eastMeters, northMeters })
    }
  })
})
