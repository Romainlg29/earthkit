import type { GeographicVolume } from '@earthkit/globe/query'
import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three'
import { describe, test } from 'vitest'

import { TrackClock, Tracks } from '../src/index.js'

const COUNT = 10_000
const BENCH_OPTIONS = { time: 300, warmupTime: 100 }
const FRANCE = { westDegrees: -5, southDegrees: 42, eastDegrees: 9, northDegrees: 51, minimumHeightMeters: 8000 }

/** Sectors of 24 sides, 1.5 degrees around their middle. */
const SECTORS = Array.from({ length: 100 }, (_unused, index): GeographicVolume => {
  const outline = Array.from({ length: 24 }, (_side, side) => {
    const angle = (side / 24) * 2 * Math.PI

    return [(index % 10) * 3 - 12 + 1.5 * Math.cos(angle), Math.floor(index / 10) * 3 + 35 + 1.5 * Math.sin(angle)]
  })

  return { polygon: { type: 'Polygon', coordinates: [outline] }, minimumHeightMeters: 5000, maximumHeightMeters: 11_000 }
})

describe(`${COUNT} objects of a Tracks over Europe`, () => {
  const clock = new TrackClock({ playing: false, timeSeconds: 150 })
  const tracks = new Tracks({ model: new Mesh(new BoxGeometry(1, 2, 1), new MeshBasicMaterial()), clock })

  for (let index = 0; index < COUNT; index++) {
    const samples = Array.from({ length: 6 }, (_unused, sample) => ({
      timeSeconds: sample * 60,
      position: [((index * 7) % 400) / 10 - 15 + sample * 0.1, ((index * 13) % 330) / 10 + 34, (index * 37) % 12_000] as const,
    }))

    tracks.add(`flight ${index}`, { samples })
  }

  test('a query of France', async ({ bench }) => {
    const ids: string[] = []

    await bench('Tracks.queryVolume', () => void tracks.queryVolume(FRANCE, ids)).run(BENCH_OPTIONS)
  })

  test('100 sectors', async ({ bench }) => {
    const found: string[][] = []

    await bench('Tracks.queryVolumes', () => void tracks.queryVolumes(SECTORS, found)).run(BENCH_OPTIONS)
  })
})
