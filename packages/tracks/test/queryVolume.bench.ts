import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three'
import { describe, test } from 'vitest'

import { PositionGrid, queryVolume, TrackClock, Tracks, type BoxVolume, type GeographicVolume, type PositionColumns } from '../src/index.js'

const HUBS = [
  [2, 49],
  [-74, 41],
  [116, 40],
  [140, 36],
  [55, 25],
  [-46, -23],
  [151, -34],
] as const
const FRANCE: BoxVolume = { westDegrees: -5, southDegrees: 42, eastDegrees: 9, northDegrees: 51, minimumHeightMeters: 8000, maximumHeightMeters: 11_000 }
const VOLUMES = {
  'an approach': { westDegrees: 1.5, southDegrees: 48, eastDegrees: 3.5, northDegrees: 49.5, maximumHeightMeters: 3000 },
  France: FRANCE,
  Europe: { westDegrees: -12, southDegrees: 35, eastDegrees: 40, northDegrees: 70 },
  'the world': { westDegrees: -180, southDegrees: -90, eastDegrees: 180, northDegrees: 90 },
}
const BENCH_OPTIONS = { time: 300, warmupTime: 100 }

/** Traffic: most of it around a few hubs, the rest anywhere, over half at cruising height. */
const createTraffic = (count: number): Required<PositionColumns> => {
  let seed = 7
  const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647
  const traffic = { longitudesDegrees: new Float64Array(count), latitudesDegrees: new Float64Array(count), heightsMeters: new Float64Array(count), count }

  for (let index = 0; index < count; index++) {
    const [longitude, latitude] = HUBS[Math.floor(random() * HUBS.length)]!
    const isNearHub = random() < 0.7

    traffic.longitudesDegrees[index] = isNearHub ? longitude + (random() + random() - 1) * 20 : random() * 360 - 180
    traffic.latitudesDegrees[index] = isNearHub ? latitude + (random() + random() - 1) * 15 : random() * 140 - 70
    traffic.heightsMeters[index] = random() < 0.6 ? 9000 + random() * 3500 : random() * 9000
  }

  return traffic
}

/** An outline of uneven sides around a place, between two heights. */
const createRegion = (longitude: number, latitude: number, radiusDegrees: number, sides: number): GeographicVolume => {
  const outline = Array.from({ length: sides }, (_unused, side) => {
    const angle = (side / sides) * 2 * Math.PI
    const radius = radiusDegrees * (0.8 + 0.2 * Math.sin(side * 1.7))

    return [longitude + radius * Math.cos(angle), latitude + radius * Math.sin(angle)]
  })

  return { polygon: { type: 'Polygon', coordinates: [outline] }, minimumHeightMeters: 5000, maximumHeightMeters: 11_000 }
}

/** One polygon each: an airspace sector, a country drawn coarsely and finely. */
const POLYGONS = {
  'a sector of 24 sides': createRegion(2, 49, 1.5, 24),
  'a country of 100 sides': createRegion(2, 49, 6, 100),
  'a country of 5000 sides': createRegion(2, 49, 6, 5000),
}
/** Sectors around the hubs, where the traffic is. */
const SECTORS = Array.from({ length: 1000 }, (_unused, index) => {
  const [longitude, latitude] = HUBS[index % HUBS.length]!

  return createRegion(longitude + ((index * 7) % 23) - 11, latitude + ((index * 5) % 17) - 8, 1.5, 24)
})

describe.each([10_000, 100_000, 1_000_000])('%i positions', count => {
  const traffic = createTraffic(count)
  const target = new Uint32Array(count)
  const grid = new PositionGrid()

  test('one update of the positions', async ({ bench }) => {
    await bench('build the grid', () => grid.update(traffic)).run(BENCH_OPTIONS)
  })

  for (const [name, volume] of Object.entries<BoxVolume>(VOLUMES)) {
    test(`a query of ${name}`, async ({ bench }) => {
      grid.update(traffic)
      if (grid.query(volume, target) !== queryVolume(volume, traffic, target)) throw new Error('The grid and the scan disagree.')

      await bench.compare(
        bench('queryVolume', () => void queryVolume(volume, traffic, target)),
        bench('built grid', () => void grid.query(volume, target)),
        BENCH_OPTIONS,
      )
    })
  }

  test('a query of 500 km around Paris', async ({ bench }) => {
    await bench('queryVolume', () => void queryVolume({ center: [2.35, 48.86], radiusMeters: 500_000 }, traffic, target)).run(BENCH_OPTIONS)
  })
})

describe.each([10_000, 100_000, 1_000_000])('polygons, %i positions', count => {
  const traffic = createTraffic(count)
  const target = new Uint32Array(count)
  const grid = new PositionGrid()

  for (const [name, volume] of Object.entries(POLYGONS)) {
    test(`a query of ${name}`, async ({ bench }) => {
      grid.update(traffic)
      if (grid.query(volume, target) !== queryVolume(volume, traffic, target)) throw new Error('The grid and the scan disagree.')

      await bench.compare(
        bench('queryVolume', () => void queryVolume(volume, traffic, target)),
        bench('built grid', () => void grid.query(volume, target)),
        BENCH_OPTIONS,
      )
    })
  }

  for (const sectorCount of [1, 10, 100, 1000]) {
    test(`an update of the positions, then ${sectorCount} sectors`, async ({ bench }) => {
      const sectors = SECTORS.slice(0, sectorCount)

      grid.update(traffic)
      for (const volume of sectors.slice(0, 50)) {
        if (grid.query(volume, target) !== queryVolume(volume, traffic, target)) throw new Error('The grid and the scan disagree.')
      }

      const options = { time: 200, iterations: 8, warmupTime: 50, warmupIterations: 2 }

      await bench('built grid', () => {
        grid.update(traffic)
        for (const volume of sectors) grid.query(volume, target)
      }).run(options)
      // Its time grows with the sectors: a thousand over a million positions would take seconds a run.
      if (sectorCount * count > 100_000_000) return

      await bench('queryVolume', () => {
        for (const volume of sectors) queryVolume(volume, traffic, target)
      }).run(options)
    })
  }
})

describe('10000 objects of a Tracks', () => {
  const { longitudesDegrees, latitudesDegrees, heightsMeters, count } = createTraffic(10_000)
  const clock = new TrackClock({ playing: false, timeSeconds: 150 })
  const tracks = new Tracks({ model: new Mesh(new BoxGeometry(1, 2, 1), new MeshBasicMaterial()), clock })

  for (let index = 0; index < count; index++) {
    const samples = Array.from({ length: 6 }, (_unused, sample) => ({
      timeSeconds: sample * 60,
      position: [longitudesDegrees[index]! + sample * 0.1, latitudesDegrees[index]!, heightsMeters[index]!] as const,
    }))

    tracks.add(`flight ${index}`, { samples })
  }

  test('a query of France', async ({ bench }) => {
    const ids: string[] = []

    await bench('Tracks.queryVolume', () => void tracks.queryVolume(FRANCE, ids)).run(BENCH_OPTIONS)
  })

  test('100 sectors', async ({ bench }) => {
    const sectors = SECTORS.slice(0, 100)
    const found: string[][] = []

    await bench('Tracks.queryVolumes', () => void tracks.queryVolumes(sectors, found)).run(BENCH_OPTIONS)
  })
})
