import { describe, expect, it } from 'vitest'

import { createRandom, find } from './helpers/findInVolume.js'

const at = (...positions: Array<[number, number]>) => positions.map(([longitude, latitude]) => [longitude, latitude, 1000] as const)
const inside = (coordinates: Array<Array<[number, number]>>, ...positions: Array<[number, number]>) =>
  find({ polygon: { type: 'Polygon', coordinates } }, at(...positions))
const square = (west: number, south: number, size: number): Array<[number, number]> => [
  [west, south],
  [west + size, south],
  [west + size, south + size],
  [west, south + size],
  [west, south],
]

describe('queryVolume in a polygon', () => {
  it('leaves out its holes, and what is above or below', () => {
    const polygon = { type: 'Polygon' as const, coordinates: [square(0, 0, 10), square(4, 4, 2)] }

    expect(find({ polygon }, at([1, 1], [5, 5], [11, 5], [5, 7]))).toEqual([0, 3])
    expect(find({ polygon, minimumHeightMeters: 1001 }, at([1, 1]))).toEqual([])
    expect(find({ polygon, maximumHeightMeters: 1000 }, at([1, 1]))).toEqual([0])
  })
})

describe('a polygon round the Earth', () => {
  it('crosses the antimeridian, in one outline however written or cut in two', () => {
    const positions = at([175, 5], [-175, 5], [185, 5], [180, 5], [-180, 5], [165, 5], [-165, 5], [0, 5])
    const wrapped = square(170, 0, 20).map(([longitude, latitude]): [number, number] => [longitude > 180 ? longitude - 360 : longitude, latitude])
    const coordinates = [[square(170, 0, 10)], [square(-180, 0, 10)]]

    for (const outline of [square(170, 0, 20), square(-190, 0, 20), wrapped]) {
      expect(find({ polygon: { type: 'Polygon', coordinates: [outline] } }, positions)).toEqual([0, 1, 2, 3, 4])
    }

    expect(find({ polygon: { type: 'MultiPolygon', coordinates } }, positions)).toEqual([0, 1, 2, 3, 4])
    const joined = [
      [170, 0],
      [180, 0],
      [-180, 0],
      [-170, 0],
      [-170, 10],
      [-180, 10],
      [180, 10],
      [170, 10],
      [170, 0],
    ] as Array<[number, number]>

    expect(inside([joined], [175, 5], [-175, 5], [0, 5])).toEqual([0, 1])
    expect(inside([joined.toReversed()], [175, 5], [-175, 5], [0, 5])).toEqual([0, 1])
    // A side on the antimeridian, written both ways.
    expect(
      inside(
        [
          [
            [170, 0],
            [180, 0],
            [-180, 5],
            [180, 10],
            [170, 10],
            [170, 0],
          ],
        ],
        [175, 5],
        [-175, 5],
        [0, 5],
      ),
    ).toEqual([0])
  })
})

describe('the long sides of an outline', () => {
  it('goes the way written along half a turn or a whole one', () => {
    const boxOf = (west: number, east: number, south: number, north: number): Array<[number, number]> => [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
      [west, south],
    ]
    const positions = [
      [90, 5],
      [-90, 5],
      [90, 50],
      [-90, 50],
    ] as Array<[number, number]>

    for (const [box, expected] of [
      [boxOf(0, 180, 0, 10), [0]],
      [boxOf(-180, 0, 0, 10), [1]],
      [boxOf(-180, 180, 0, 10), [0, 1]],
      [boxOf(-180, 180, -90, 90), [0, 1, 2, 3]],
    ] as const) {
      expect(inside([box], ...positions)).toEqual(expected)
      expect(inside([box.toReversed()], ...positions)).toEqual(expected)
    }
  })
})

describe('an outline that goes round the Earth', () => {
  it('keeps the band between two outlines round the Earth, and what lies more than a turn from the start', () => {
    const round = (latitude: number) => [0, 90, 180, 270, 360].map((longitude): [number, number] => [longitude, latitude])
    const pole = [
      [178, 70],
      [-90, 70],
      [0, 70],
      [90, 70],
      [170, 70],
      [-170, 60],
    ] as Array<[number, number]>

    const world = [
      [180, -90],
      [180, 90],
      [-180, 90],
      [-180, -90],
    ] as Array<[number, number]>

    expect(inside([world, round(60), round(-60)], [0, 5], [0, 75], [0, -75])).toEqual([0])
    expect(inside([round(10), round(-10)], [90, 5], [-90, -5], [90, 50], [90, -50])).toEqual([0, 1])
    // Closed as GeoJSON asks, by the same meridian written the other way.
    expect(
      inside(
        [
          [
            [-180, 60],
            [-90, 60],
            [0, 60],
            [90, 60],
            [180, 60],
            [-180, 60],
          ],
        ],
        [5, 70],
        [5, 50],
      ),
    ).toEqual([0])
    expect(inside([pole], [-175, 64], [-173, 62], [-172, 62], [-172, 80], [0, 69])).toEqual([0, 1, 3])
  })

  it('holds the pole its outline has points at, wherever its other side is', () => {
    const coast = Array.from({ length: 19 }, (_unused, index): [number, number] => [index * 20 - 180, 15])
    const southOf15 = [[-180, -90], ...coast, [180, -90], [-180, -90]] as Array<[number, number]>

    for (const outline of [southOf15, southOf15.toReversed()]) {
      expect(inside([outline], [5, 10], [5, -50], [5, -90], [5, 20], [5, 80])).toEqual([0, 1, 2])
    }

    expect(inside([southOf15.map(([longitude, latitude]) => [longitude, -latitude])], [5, -10], [5, 50], [5, -20])).toEqual([0, 1])
  })

  it('holds the pole its outline goes round', () => {
    const round = [0, 90, 180, -90, 0]

    for (const pole of [90, -90]) {
      const ring = round.map((longitude): [number, number] => [longitude, pole - Math.sign(pole) * 20])
      const north = Math.sign(pole)

      for (const outline of [ring, ring.toReversed()]) {
        expect(inside([outline], [10, 80 * north], [-170, 89 * north], [0, 75 * north], [10, 60 * north], [10, -80 * north], [30, pole])).toEqual([0, 1, 2, 5])
      }
    }
  })
})

describe('the sides of a polygon', () => {
  it('finds what a test of every side finds, in outlines of many sides', () => {
    const random = createRandom(11)

    for (const sides of [3, 4, 7, 60, 3000]) {
      const outline = Array.from({ length: sides }, (_unused, side): [number, number] => {
        const angle = (side / sides) * 2 * Math.PI
        const radius = 5 + random() * 10

        return [20 + radius * Math.cos(angle), 40 + radius * Math.sin(angle)]
      })
      const positions = Array.from({ length: 5000 }, () => [5 + random() * 30, 25 + random() * 30, 0] as const)
      const expected = positions.flatMap(([longitude, latitude], index) => {
        let isInside = false

        for (let side = 0; side < sides; side++) {
          const [fromX, fromY] = outline[side]!
          const [toX, toY] = outline[(side + 1) % sides]!

          if (fromY > latitude !== toY > latitude && longitude < ((toX - fromX) * (latitude - fromY)) / (toY - fromY) + fromX) isInside = !isInside
        }

        return isInside ? [index] : []
      })

      expect(expected.length).toBeGreaterThan(100)
      expect(find({ polygon: { type: 'Polygon', coordinates: [outline] } }, positions)).toEqual(expected)
    }
  })
})

describe('a polygon without an area', () => {
  it('is empty without an outline, and refuses one that is not finite', () => {
    expect(inside([], [0, 0])).toEqual([])
    expect(
      inside(
        [
          [
            [0, 0],
            [1, 1],
          ],
        ],
        [0.5, 0.5],
      ),
    ).toEqual([])
    expect(find({ polygon: { type: 'MultiPolygon', coordinates: [] } }, at([0, 0]))).toEqual([])
    expect(() =>
      inside(
        [
          [
            [0, 0],
            [1, 0],
            [Number.NaN, 1],
          ],
        ],
        [0, 0],
      ),
    ).toThrow(/finite positions, got \[NaN, 1\]/)
    expect(() =>
      inside(
        [
          [
            [Number.NaN, 0],
            [1, 0],
            [1, 1],
          ],
        ],
        [0, 0],
      ),
    ).toThrow(/finite positions/)
  })
})
