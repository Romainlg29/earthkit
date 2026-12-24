import { geodeticToEarthCentered } from '@earthkit/globe/geodesy'
import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three'
import { describe, expect, it } from 'vitest'

import { queryVolume, TrackClock, Tracks, type GeographicVolume } from '../src/index.js'

const createRandom = (seed: number) => () => {
  seed = (seed * 16_807) % 2_147_483_647

  return seed / 2_147_483_647
}

const columnsOf = (positions: ReadonlyArray<readonly [number, number, number]>) => ({
  longitudesDegrees: Float64Array.from(positions, position => position[0]),
  latitudesDegrees: Float64Array.from(positions, position => position[1]),
  heightsMeters: Float64Array.from(positions, position => position[2]),
})

const find = (volume: GeographicVolume, positions: ReadonlyArray<readonly [number, number, number]>): number[] => {
  const target = new Uint32Array(positions.length)

  return [...target.subarray(0, queryVolume(volume, columnsOf(positions), target))]
}

const toCartesian = ([longitude, latitude, height]: readonly [number, number, number]): Float64Array => {
  const target = new Float64Array(3)

  geodeticToEarthCentered((longitude * Math.PI) / 180, (latitude * Math.PI) / 180, height, target)

  return target
}

const distanceMeters = (from: readonly [number, number, number], to: readonly [number, number, number]): number => {
  const [first, second] = [toCartesian(from), toCartesian(to)]

  return Math.hypot(first[0]! - second[0]!, first[1]! - second[1]!, first[2]! - second[2]!)
}

describe('queryVolume in a box', () => {
  const france = { westDegrees: -5, southDegrees: 42, eastDegrees: 9, northDegrees: 51 }

  it('keeps what is between its sides and heights, limits included', () => {
    const positions = [
      [2, 48, 10_000],
      [2, 48, 7999],
      [10, 48, 10_000],
      [2, 52, 10_000],
      [-5, 42, 8000],
      [9, 51, 11_000],
      [2, 48, 11_001],
    ] as const

    expect(find({ ...france, minimumHeightMeters: 8000, maximumHeightMeters: 11_000 }, positions)).toEqual([0, 4, 5])
    expect(find(france, positions)).toEqual([0, 1, 4, 5, 6])
  })

  it('crosses the antimeridian, whichever way longitudes there are written', () => {
    const positions = [
      [175, 0, 0],
      [180, 0, 0],
      [-180, 0, 0],
      [-175, 0, 0],
      [185, 0, 0],
      [0, 0, 0],
      [-169, 0, 0],
    ] as const
    const across = { southDegrees: -10, northDegrees: 10 }

    expect(find({ ...across, westDegrees: 170, eastDegrees: -170 }, positions)).toEqual([0, 1, 2, 3, 4])
    expect(find({ ...across, westDegrees: 170, eastDegrees: 190 }, positions)).toEqual([0, 1, 2, 3, 4])
    expect(find({ ...across, westDegrees: -180, eastDegrees: -170 }, positions)).toEqual([1, 2, 3, 4])
    expect(find({ ...across, westDegrees: -180, eastDegrees: 180 }, positions)).toHaveLength(positions.length)
  })

  it('searches single precision columns', () => {
    const { longitudesDegrees, latitudesDegrees, heightsMeters } = columnsOf([
      [2.35, 48.86, 9000],
      [20, 48, 9000],
    ])
    const single = {
      longitudesDegrees: Float32Array.from(longitudesDegrees),
      latitudesDegrees: Float32Array.from(latitudesDegrees),
      heightsMeters: Float32Array.from(heightsMeters),
    }

    expect(queryVolume(france, single, new Uint32Array(2))).toBe(1)
  })

  it('leaves out positions with a NaN and those past count', () => {
    const positions = columnsOf([
      [2, 48, 0],
      [Number.NaN, 48, 0],
      [2, 48, Number.NaN],
      [3, 48, 0],
    ])
    const target = new Uint32Array(4)

    expect(queryVolume(france, positions, target)).toBe(2)
    expect(queryVolume(france, { ...positions, count: 3 }, target)).toBe(1)
  })
})

describe('queryVolume in a sphere', () => {
  it('finds exactly what a distance to every position finds, at the poles and the antimeridian too', () => {
    const random = createRandom(7)
    const centers = [
      [2.35, 48.86, 0],
      [179.9, -17, 10_000],
      [30, 89.9, 0],
      [-60, -90, 3000],
      [0, 0, -5000],
      [100, 70, 400_000],
    ] as const

    for (const center of centers) {
      for (const radiusMeters of [500, 50_000, 1_500_000, 7_000_000, 13_000_000]) {
        const spread = (radiusMeters / 111_000) * 1.5
        // Around the center for the most part: a sphere's box is wrong at its rim first.
        const positions = Array.from({ length: 2000 }, () => {
          const latitude = Math.min(90, Math.max(-90, center[1] + (random() * 2 - 1) * spread))
          const reach = Math.min(180, spread / Math.max(Math.cos((latitude * Math.PI) / 180), 1e-6))

          return [
            ((center[0] + (random() * 2 - 1) * reach + 540) % 360) - 180,
            latitude,
            center[2] + (random() * 2 - 1) * Math.min(radiusMeters, 12_000),
          ] as const
        })
        const expected = positions.flatMap((position, index) => (distanceMeters(center, position) <= radiusMeters ? [index] : []))

        expect(expected.length).toBeGreaterThan(0)
        expect(find({ center, radiusMeters }, positions)).toEqual(expected)
      }
    }
  })

  it('finds what is deep below the ellipsoid', () => {
    const center = [0, 21.454183, -700_000] as const
    const hypocentre = [0.977309, 21.461385, -700_000] as const

    expect(distanceMeters(center, hypocentre)).toBeLessThan(100_000)
    expect(find({ center, radiusMeters: 100_000 }, [hypocentre])).toEqual([0])
    expect(find({ center, radiusMeters: 6_500_000 }, [[180, -80, -6_300_000]])).toEqual([0])
  })

  it('finds what lies on its surface', () => {
    for (let longitude = -180; longitude < 180; longitude += 7) {
      expect(find({ center: [longitude, -53, 0], radiusMeters: 1000 }, [[longitude, -53, 1000]])).toEqual([0])
    }
  })

  it('finds the center itself with no radius', () => {
    expect(
      find({ center: [12.3, 45.6, 789], radiusMeters: 0 }, [
        [12.3, 45.6, 789],
        [12.3, 45.6, 790],
      ]),
    ).toEqual([0])
  })
})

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

describe('what queryVolume refuses', () => {
  it('says what to change', () => {
    const box = { westDegrees: 0, southDegrees: 0, eastDegrees: 1, northDegrees: 1 }

    expect(() => find({ ...box, southDegrees: 2 }, [])).toThrow(/southDegrees \(2\) must not be above/)
    expect(() => find({ ...box, westDegrees: Number.NaN }, [])).toThrow(/finite westDegrees/)
    expect(() => find({ ...box, minimumHeightMeters: 2, maximumHeightMeters: 1 }, [])).toThrow(/minimumHeightMeters \(2\)/)
    expect(() => find({ center: [0, 0], radiusMeters: -1 }, [])).toThrow(/radiusMeters of 0 or more/)
    expect(() => queryVolume(box, columnsOf([[0, 0, 0]]), new Uint32Array(0))).toThrow(/at least 1 values, the shortest holds 0/)
  })
})

const model = new Mesh(new BoxGeometry(1, 2, 1), new MeshBasicMaterial())
const box = { westDegrees: 0, southDegrees: -1, eastDegrees: 1, northDegrees: 1 }

describe('Tracks.queryVolume', () => {
  it('finds objects where they are at the time of the clock', () => {
    const clock = new TrackClock({ playing: false })
    const tracks = new Tracks({ model, clock, interpolation: 'linear' })

    tracks.add('crossing', {
      samples: [
        { timeSeconds: 0, position: [-1, 0, 9000] },
        { timeSeconds: 40, position: [3, 0, 9000] },
      ],
    })
    tracks.add('parked', { samples: [{ timeSeconds: 0, position: [0.5, 0, 0] }] })
    tracks.add('unknown')
    const ids: string[] = ['left', 'from', 'before']

    expect(tracks.queryVolume(box, ids)).toBe(ids)
    expect(ids).toEqual(['parked'])
    clock.seek(15)
    expect(tracks.queryVolume(box)).toEqual(['crossing', 'parked'])
    expect(tracks.queryVolume({ ...box, minimumHeightMeters: 100 })).toEqual(['crossing'])
    expect(tracks.queryVolume({ center: [0.5, 0, 9000], radiusMeters: 1000 })).toEqual(['crossing'])
    expect(
      tracks.queryVolume({
        polygon: {
          type: 'Polygon',
          coordinates: [
            [
              [0, -1],
              [1, -1],
              [0.5, 1],
            ],
          ],
        },
        minimumHeightMeters: 100,
      }),
    ).toEqual(['crossing'])
    clock.seek(30)
    expect(tracks.queryVolume(box)).toEqual(['parked'])
  })
})

describe('what Tracks.queryVolume keeps right', () => {
  it('finds an object by its samples of now, however they came since it was drawn', () => {
    const tracks = new Tracks({ model, clock: new TrackClock({ playing: false, timeSeconds: 5 }) })
    const track = tracks.add('a')
    const { objects } = tracks as unknown as { objects: Array<{ placedSeconds: number }> }

    objects[0]!.placedSeconds = 5
    track.add({ timeSeconds: 0, position: [50, 40, 1000] })
    expect(tracks.queryVolume(box)).toEqual([])
    expect(tracks.queryVolume({ center: [50, 40, 1000], radiusMeters: 10 })).toEqual(['a'])
    tracks.addSample('a', { timeSeconds: 5, position: [0.5, 0, 0] })
    expect(tracks.queryVolume(box)).toEqual(['a'])
  })

  it('keeps a level flight in at a limit of its own height, and an object parked on a side of the box', () => {
    const clock = new TrackClock({ playing: false })
    const tracks = new Tracks({ model, clock })
    const heightMeters = 11_277.6

    for (let sample = 0, timeSeconds = 1.8e9; sample < 40; sample++, timeSeconds += 5 + ((sample * 7) % 11)) {
      tracks.addSample('level', { timeSeconds, position: [sample * 0.01, 0.5, heightMeters] })
    }

    for (let step = 0; step < 3000; step++) {
      clock.seek(1.8e9 + step * 0.1037)
      expect(tracks.queryVolume({ ...box, minimumHeightMeters: heightMeters, maximumHeightMeters: heightMeters })).toEqual(['level'])
    }

    for (let latitude = -90; latitude <= 90; latitude++) {
      tracks.add('parked', { samples: [{ timeSeconds: 0, position: [7, latitude] }] })
      expect(tracks.queryVolume({ westDegrees: 6, southDegrees: latitude, eastDegrees: 8, northDegrees: latitude })).toEqual(['parked'])
    }
  })

  it('leaves out objects hidden outside their samples', () => {
    const clock = new TrackClock({ playing: false, timeSeconds: 20 })
    const tracks = new Tracks({ model, clock, showOutsideSamples: false })

    tracks.add('landed', {
      samples: [
        { timeSeconds: 0, position: [0.5, 0] },
        { timeSeconds: 10, position: [0.6, 0] },
      ],
    })
    expect(tracks.queryVolume(box)).toEqual([])
    tracks.setSettings({ showOutsideSamples: true })
    expect(tracks.queryVolume(box)).toEqual(['landed'])
  })
})
