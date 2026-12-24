import { describe, expect, it } from 'vitest'

import { geodeticToEarthCentered } from '../src/geodesy.js'
import { queryVolume, VolumeTest } from '../src/query/index.js'
import { columnsOf, createRandom, find } from './helpers/findInVolume.js'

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

describe('what queryVolume refuses', () => {
  it('says what to change', () => {
    const box = { westDegrees: 0, southDegrees: 0, eastDegrees: 1, northDegrees: 1 }

    expect(() => find({ ...box, southDegrees: 2 }, [])).toThrow(/southDegrees \(2\) must not be above/)
    expect(() => find({ ...box, westDegrees: Number.NaN }, [])).toThrow(/finite westDegrees/)
    expect(() => find({ ...box, minimumHeightMeters: 2, maximumHeightMeters: 1 }, [])).toThrow(/minimumHeightMeters \(2\)/)
    expect(() => find({ center: [0, 0], radiusMeters: -1 }, [])).toThrow(/radiusMeters of 0 or more/)
    expect(() => queryVolume(box, columnsOf([[0, 0, 0]]), new Uint32Array(0))).toThrow(/target must hold at least 1 values, it holds 0/)
  })
})

describe('VolumeTest', () => {
  it('tests one position at a time, of one volume after another', () => {
    expect(new VolumeTest().contains(0, 0, 0)).toBe(false)
    const test = new VolumeTest({ westDegrees: 170, southDegrees: -10, eastDegrees: -170, northDegrees: 10, maximumHeightMeters: 5000 })

    expect(test.contains(-175, 0, 1000)).toBe(true)
    expect(test.contains(-175, 0, 6000)).toBe(false)
    expect(test.contains(Number.NaN, 0, 1000)).toBe(false)
    test.set({ center: [2.35, 48.86], radiusMeters: 50_000 })
    expect(test.contains(2.55, 49.01, 1200)).toBe(true)
    expect(test.contains(-175, 0, 1000)).toBe(false)
  })
})
