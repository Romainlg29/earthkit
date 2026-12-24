import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three'
import { describe, test } from 'vitest'

import { queryVolume, TrackClock, Tracks, type BoxVolume, type GeographicVolume, type PositionColumns } from '../src/index.js'
import { VolumeTest } from '../src/queryVolume.js'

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

interface Region {
  volume: GeographicVolume
  box: BoxVolume
}

/** An outline of uneven sides around a place, between two heights, and the box around it. */
const createRegion = (longitude: number, latitude: number, radiusDegrees: number, sides: number): Region => {
  const outline = Array.from({ length: sides }, (_unused, side) => {
    const angle = (side / sides) * 2 * Math.PI
    const radius = radiusDegrees * (0.8 + 0.2 * Math.sin(side * 1.7))

    return [longitude + radius * Math.cos(angle), latitude + radius * Math.sin(angle)]
  })
  const heights = { minimumHeightMeters: 5000, maximumHeightMeters: 11_000 }

  return {
    volume: { polygon: { type: 'Polygon', coordinates: [outline] }, ...heights },
    box: {
      westDegrees: longitude - radiusDegrees,
      southDegrees: latitude - radiusDegrees,
      eastDegrees: longitude + radiusDegrees,
      northDegrees: latitude + radiusDegrees,
      ...heights,
    },
  }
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

/** The alternative the scan is measured against: positions sorted into cells of 2 degrees by 2500 m, built again at every update. */
class Grid {
  protected readonly starts = new Uint32Array(180 * 90 * 6 + 1)
  protected readonly cells: Uint32Array
  protected readonly sorted: Uint32Array
  protected readonly test = new VolumeTest()

  constructor(protected readonly positions: Required<PositionColumns>) {
    this.cells = new Uint32Array(positions.count)
    this.sorted = new Uint32Array(positions.count)
  }

  build(): void {
    const { longitudesDegrees, latitudesDegrees, heightsMeters, count } = this.positions

    this.starts.fill(0)
    for (let index = 0; index < count; index++) {
      const column = Math.min(Math.floor((longitudesDegrees[index]! + 180) / 2), 179)
      const row = Math.min(Math.floor((latitudesDegrees[index]! + 90) / 2), 89)
      const cell = (row * 180 + column) * 6 + this.layerAt(heightsMeters[index]!)

      this.cells[index] = cell
      this.starts[cell]!++
    }

    for (let cell = 1; cell < this.starts.length; cell++) this.starts[cell]! += this.starts[cell - 1]!

    for (let index = count - 1; index >= 0; index--) this.sorted[--this.starts[this.cells[index]!]!] = index
  }

  /** `box` holds the volume: the cells to look in. */
  query(volume: GeographicVolume, box: BoxVolume, target: Uint32Array): number {
    const { longitudesDegrees, latitudesDegrees, heightsMeters } = this.positions
    const lastRow = Math.min(Math.floor((box.northDegrees + 90) / 2), 89)
    const lastColumn = Math.min(Math.floor((box.eastDegrees + 180) / 2), 179)
    const lowest = this.layerAt(box.minimumHeightMeters ?? -Infinity)
    const highest = this.layerAt(box.maximumHeightMeters ?? Infinity)
    let found = 0

    this.test.set(volume)
    for (let row = Math.floor((box.southDegrees + 90) / 2); row <= lastRow; row++) {
      for (let column = Math.floor((box.westDegrees + 180) / 2); column <= lastColumn; column++) {
        const cell = (row * 180 + column) * 6
        const end = this.starts[cell + highest + 1]!

        for (let place = this.starts[cell + lowest]!; place < end; place++) {
          const index = this.sorted[place]!

          if (this.test.contains(longitudesDegrees[index]!, latitudesDegrees[index]!, heightsMeters[index]!)) target[found++] = index
        }
      }
    }

    return found
  }

  protected layerAt(heightMeters: number): number {
    return Math.min(Math.max(Math.floor(heightMeters / 2500), 0), 5)
  }
}

describe.each([10_000, 100_000, 1_000_000])('%i positions', count => {
  const traffic = createTraffic(count)
  const target = new Uint32Array(count)
  const grid = new Grid(traffic)

  test('one update of the positions', async ({ bench }) => {
    await bench('build the grid', () => grid.build()).run(BENCH_OPTIONS)
  })

  for (const [name, volume] of Object.entries<BoxVolume>(VOLUMES)) {
    test(`a query of ${name}`, async ({ bench }) => {
      grid.build()
      if (grid.query(volume, volume, target) !== queryVolume(volume, traffic, target)) throw new Error('The grid and the scan disagree.')

      await bench.compare(
        bench('queryVolume', () => void queryVolume(volume, traffic, target)),
        bench('built grid', () => void grid.query(volume, volume, target)),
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
  const grid = new Grid(traffic)

  for (const [name, { volume, box }] of Object.entries(POLYGONS)) {
    test(`a query of ${name}`, async ({ bench }) => {
      grid.build()
      if (grid.query(volume, box, target) !== queryVolume(volume, traffic, target)) throw new Error('The grid and the scan disagree.')

      await bench.compare(
        bench('queryVolume', () => void queryVolume(volume, traffic, target)),
        bench('built grid', () => void grid.query(volume, box, target)),
        BENCH_OPTIONS,
      )
    })
  }

  for (const sectorCount of [1, 10, 100, 1000]) {
    test(`an update of the positions, then ${sectorCount} sectors`, async ({ bench }) => {
      const sectors = SECTORS.slice(0, sectorCount)

      grid.build()
      for (const { volume, box } of sectors.slice(0, 50)) {
        if (grid.query(volume, box, target) !== queryVolume(volume, traffic, target)) throw new Error('The grid and the scan disagree.')
      }

      const options = { time: 200, iterations: 8, warmupTime: 50, warmupIterations: 2 }

      await bench('built grid', () => {
        grid.build()
        for (const { volume, box } of sectors) grid.query(volume, box, target)
      }).run(options)
      // Its time grows with the sectors: a thousand over a million positions would take seconds a run.
      if (sectorCount * count > 100_000_000) return

      await bench('queryVolume', () => {
        for (const { volume } of sectors) queryVolume(volume, traffic, target)
      }).run(options)
    })
  }
})

describe('10000 objects of a Tracks', () => {
  test('a query of France', async ({ bench }) => {
    const { longitudesDegrees, latitudesDegrees, heightsMeters, count } = createTraffic(10_000)
    const clock = new TrackClock({ playing: false })
    const tracks = new Tracks({ model: new Mesh(new BoxGeometry(1, 2, 1), new MeshBasicMaterial()), clock })
    const ids: string[] = []

    for (let index = 0; index < count; index++) {
      const samples = Array.from({ length: 6 }, (_unused, sample) => ({
        timeSeconds: sample * 60,
        position: [longitudesDegrees[index]! + sample * 0.1, latitudesDegrees[index]!, heightsMeters[index]!] as const,
      }))

      tracks.add(`flight ${index}`, { samples })
    }

    clock.seek(150)
    await bench('Tracks.queryVolume', () => void tracks.queryVolume(FRANCE, ids)).run(BENCH_OPTIONS)
  })
})
