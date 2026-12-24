import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three'
import { describe, expect, it } from 'vitest'

import { TrackClock, Tracks } from '../src/index.js'

const createRandom = (seed: number) => () => {
  seed = (seed * 16_807) % 2_147_483_647

  return seed / 2_147_483_647
}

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

describe('Tracks.queryVolumes', () => {
  it('gives the objects of many volumes as it gives those of each', () => {
    const random = createRandom(3)
    const clock = new TrackClock({ playing: false })
    const tracks = new Tracks({ model, clock, showOutsideSamples: false })

    for (let index = 0; index < 500; index++) {
      const longitude = random() * 8 - 5
      const samples = [0, 20 + random() * 60].map(timeSeconds => ({ timeSeconds, position: [longitude + timeSeconds / 20, random() * 4 - 2, 5000] as const }))

      tracks.add(`${index}`, { samples })
    }

    const volumes = [box, { center: [2, 0, 5000] as const, radiusMeters: 80_000 }, { ...box, minimumHeightMeters: 6000 }]
    const target = [['stale'], ['stale'], ['stale'], ['stale']]

    for (const timeSeconds of [0, 30, 70, 10]) {
      clock.seek(timeSeconds)
      const found = tracks.queryVolumes(volumes, target)

      expect(found).toBe(target)
      expect(found[0]!.length).toBeGreaterThan(0)
      expect(found.map(ids => ids.toSorted())).toEqual(volumes.map(volume => tracks.queryVolume(volume).toSorted()))
      tracks.remove(`${timeSeconds}`)
    }

    expect(tracks.queryVolumes([])).toEqual([])
  })
})
