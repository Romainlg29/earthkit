import { ViewMorph, type GeographicInstances } from '@earthkit/globe'
import type { PluginContext, PluginFrame } from '@earthkit/globe/plugin'
import { BoxGeometry, Color, Mesh, MeshBasicMaterial, PerspectiveCamera, type Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { Track, TrackClock, Tracks, type TrackState } from '../src/index.js'
import { TrackTrails } from '../src/trackTrails.js'

const createState = (): TrackState => ({
  longitudeDegrees: 0,
  latitudeDegrees: 0,
  heightMeters: 0,
  headingDegrees: 0,
  pitchDegrees: 0,
  rollDegrees: 0,
  speedMetersPerSecond: 0,
})

const readAt = (track: Track, timeSeconds: number): TrackState => {
  const state = createState()

  expect(track.read(timeSeconds, state)).toBe(true)

  return state
}

describe('Track', () => {
  it('runs straight between samples when linear, with its heading and speed', () => {
    const track = new Track({ interpolation: 'linear' })

    track.add({ timeSeconds: 0, position: [0, 0, 100] })
    track.add({ timeSeconds: 100, position: [0.1, 0, 200] })
    const state = readAt(track, 50)

    expect(state.longitudeDegrees).toBeCloseTo(0.05, 6)
    expect(state.heightMeters).toBeCloseTo(150, 6)
    expect(state.headingDegrees).toBeCloseTo(90, 6)
    expect(state.speedMetersPerSecond).toBeCloseTo(111.2, 0)
  })

  it('passes through its samples when smooth, without a jump in speed', () => {
    const track = new Track()

    track.add({ timeSeconds: 0, position: [0, 0] })
    track.add({ timeSeconds: 10, position: [0.01, 0] })
    track.add({ timeSeconds: 20, position: [0.01, 0.01] })
    expect(readAt(track, 10).longitudeDegrees).toBeCloseTo(0.01, 9)
    expect(readAt(track, 9.999).headingDegrees).toBeCloseTo(readAt(track, 10.001).headingDegrees, 1)
    expect(readAt(track, 9.999).speedMetersPerSecond).toBeCloseTo(readAt(track, 10.001).speedMetersPerSecond, 0)
  })

  it('does not overshoot where the object stopped', () => {
    const track = new Track()

    track.add({ timeSeconds: 0, position: [0, 0] })
    track.add({ timeSeconds: 10, position: [0.01, 0] })
    track.add({ timeSeconds: 20, position: [0.01, 0] })
    for (let time = 10; time <= 20; time++) expect(readAt(track, time).longitudeDegrees).toBeCloseTo(0.01, 9)
  })

  it('crosses the antimeridian the short way', () => {
    const track = new Track({ interpolation: 'linear' })

    track.add({ timeSeconds: 0, position: [179, 0] })
    track.add({ timeSeconds: 10, position: [-179, 0] })
    expect(Math.abs(readAt(track, 5).longitudeDegrees)).toBeCloseTo(180, 6)
  })
})

describe('the samples of a Track', () => {
  it('puts a late sample in its place and replaces one at the same time', () => {
    const track = new Track({ interpolation: 'linear' })

    track.add({ timeSeconds: 0, position: [0, 0] })
    track.add({ timeSeconds: 20, position: [2, 0] })
    track.add({ timeSeconds: 10, position: [0, 0] })
    track.add({ timeSeconds: 20, position: [1, 0] })
    expect(track.sampleCount).toBe(3)
    expect(readAt(track, 10).longitudeDegrees).toBeCloseTo(0, 9)
    expect(readAt(track, 30).longitudeDegrees).toBeCloseTo(1, 9)
  })

  it('goes on past the last sample for as long as asked, then stands', () => {
    const track = new Track({ interpolation: 'linear', extrapolateSeconds: 5 })

    track.add({ timeSeconds: 0, position: [0, 0] })
    track.add({ timeSeconds: 10, position: [0.01, 0] })
    expect(readAt(track, 14).longitudeDegrees).toBeCloseTo(0.014, 6)
    const later = readAt(track, 100)

    expect(later.longitudeDegrees).toBeCloseTo(0.015, 6)
    expect(later.speedMetersPerSecond).toBe(0)
  })

  it('turns the short way between given headings', () => {
    const track = new Track()

    track.add({ timeSeconds: 0, position: [0, 0], headingDegrees: 350 })
    track.add({ timeSeconds: 10, position: [0, 0], headingDegrees: 20 })
    expect(readAt(track, 5).headingDegrees).toBeCloseTo(5, 6)
  })

  it('drops samples past its history, keeping the way right through many', () => {
    const track = new Track({ historySeconds: 60 })

    for (let time = 0; time < 5000; time++) track.add({ timeSeconds: time, position: [time * 1e-4, 0] })

    expect(track.sampleCount).toBeLessThanOrEqual(62)
    expect(readAt(track, 4990.5).longitudeDegrees).toBeCloseTo(0.49905, 7)
  })

  it('reads nothing without samples', () => {
    expect(new Track().read(0, createState())).toBe(false)
  })
})

describe('a standing object', () => {
  it('faces the way it came while it stands, whatever was read before', () => {
    const track = new Track()

    track.add({ timeSeconds: 0, position: [0, 0] })
    track.add({ timeSeconds: 10, position: [0.01, 0] })
    track.add({ timeSeconds: 500, position: [0.01, 0] })
    expect(readAt(track, 400).headingDegrees).toBeCloseTo(90, 3)
    expect(readAt(track, 900).headingDegrees).toBeCloseTo(90, 3)

    // Slowing down to stand after a turn, it does not look back at the leg before.
    const turning = new Track()

    turning.add({ timeSeconds: 0, position: [0, 0] })
    turning.add({ timeSeconds: 600, position: [0.05, 0] })
    turning.add({ timeSeconds: 1200, position: [0.05, 0.05] })
    turning.add({ timeSeconds: 1800, position: [0.05, 0.05] })
    for (const time of [1199.5, 1199.99, 1200, 1500]) expect(Math.abs(((readAt(turning, time).headingDegrees + 180) % 360) - 180)).toBeLessThan(15)

    // Paris to New York leaves to the west-north-west and arrives from the north-east.
    const flight = new Track()

    flight.add({ timeSeconds: -500, position: [2.35, 48.86] })
    flight.add({ timeSeconds: 0, position: [2.35, 48.86] })
    flight.add({ timeSeconds: 28_000, position: [-74, 40.71] })
    for (const time of [-600, 0, 0.5, 5]) expect(readAt(flight, time).headingDegrees).toBeCloseTo(291.5, 0)

    expect(readAt(flight, 30_000).headingDegrees).toBeCloseTo(233.5, 0)

    const waiting = new Track()

    waiting.add({ timeSeconds: 0, position: [0, 0] })
    waiting.add({ timeSeconds: 100, position: [0, 0] })
    waiting.add({ timeSeconds: 110, position: [0, -0.01] })
    expect(readAt(waiting, 50).headingDegrees).toBeCloseTo(180, 3)
  })
})

describe('TrackClock', () => {
  it('plays at its rate and starts again when looping', () => {
    const clock = new TrackClock({ range: [100, 200], rate: 50, loop: true })

    clock.tick(0)
    clock.tick(1000)
    expect(clock.timeSeconds).toBe(150)
    clock.tick(1700)
    clock.tick(2200)
    expect(clock.timeSeconds).toBe(110)
  })

  it('stops at the end of its range and plays again from the start', () => {
    const clock = new TrackClock({ range: [0, 10], rate: 20 })

    clock.tick(0)
    expect(clock.tick(1000)).toBe(false)
    expect(clock.getState()).toMatchObject({ playing: false, timeSeconds: 10 })
    clock.play()
    expect(clock.timeSeconds).toBe(0)
  })

  it('moves once per frame for several tracks', () => {
    const clock = new TrackClock()

    clock.tick(0)
    clock.tick(1000)
    clock.tick(1000)
    expect(clock.timeSeconds).toBe(1)
  })

  it('goes on from where it paused, however long the pause', () => {
    const clock = new TrackClock({ timeSeconds: 100 })

    clock.tick(0)
    clock.tick(500)
    clock.pause()
    clock.play()
    clock.tick(3_600_000)
    clock.tick(3_600_500)
    expect(clock.timeSeconds).toBe(101)
  })

  it('starts within its range, at its end when played backwards', () => {
    expect(new TrackClock({ range: [10, 20], rate: -1 }).timeSeconds).toBe(20)
    expect(new TrackClock({ range: [10, 20], timeSeconds: 50 }).timeSeconds).toBe(20)
    expect(() => new TrackClock().goLive(-5)).toThrow(/0 seconds or more/)
  })

  it('follows the real time behind it until a seek', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const clock = new TrackClock({ liveDelaySeconds: 10 })

    clock.tick(0)
    expect(clock.timeSeconds).toBe(990)
    clock.seek(500)
    clock.tick(1000)
    expect(clock.timeSeconds).toBe(501)
    vi.useRealTimers()
  })
})

describe('TrackTrails', () => {
  const lay = (trails: TrackTrails, trail: ReturnType<TrackTrails['add']>, track: Track, now: number): void => {
    trails.begin(now, null)
    trails.extend(trail, track, createState(), { timeSeconds: now })
  }

  it('covers the seconds behind the clock, playing, jumping and going back', () => {
    const trails = new TrackTrails({ seconds: 100, segments: 10 })
    const track = new Track()

    for (let time = 0; time <= 1000; time += 50) track.add({ timeSeconds: time, position: [time * 1e-3, 0] })

    const trail = trails.add('red')

    for (const now of [200, 205, 260, 800, 795, 300]) {
      lay(trails, trail, track, now)
      expect(trail.headSeconds).toBeGreaterThanOrEqual(now)
      expect(trail.headSeconds).toBeLessThan(now + 30)
      expect(trail.line.segmentCount).toBeGreaterThanOrEqual(10)
    }
  })

  it('keeps its length and lays guesses again as live positions arrive', () => {
    const tracks = new Tracks({
      model: new Mesh(new BoxGeometry(1, 2, 1), new MeshBasicMaterial()),
      trail: { seconds: 100, segments: 10 },
      extrapolateSeconds: 5,
    })
    const { trails, byId } = tracks as unknown as { trails: TrackTrails; byId: Map<string, { trail: ReturnType<TrackTrails['add']>; track: Track }> }

    // Every second to the east, then to the north: the guess ahead of the corner goes on east.
    for (let time = 0; time <= 400; time++) {
      tracks.addSample('a', { timeSeconds: time, position: time <= 300 ? [time * 1e-3, 0] : [0.3, (time - 300) * 1e-3] })
      const { trail, track } = byId.get('a')!

      lay(trails, trail, track, time + 0.5)
    }

    const { trail } = byId.get('a')!
    const { positions } = trails.lines as unknown as { positions: Float64Array }
    const flatX = Array.from({ length: trail.line.segmentCount }, (_unused, index) => positions[(trail.line.start + index) * 12 + 3]!)

    // Ten steps back from the clock, so all of the 100 seconds.
    expect(trail.line.segmentCount).toBeGreaterThanOrEqual(10)
    expect(trail.headSeconds - 400).toBeLessThan(15)
    // 0.3° is 33 396 m; nothing overshot it.
    expect(Math.max(...flatX)).toBeLessThan(33_400)
  })

  it('is laid again when the last position is corrected', () => {
    const tracks = new Tracks({ model: new Mesh(new BoxGeometry(1, 2, 1), new MeshBasicMaterial()), trail: { seconds: 100, segments: 10 } })
    const { byId } = tracks as unknown as { byId: Map<string, { trail: { headSeconds: number } }> }

    tracks.addSample('a', { timeSeconds: 0, position: [0, 0] })
    tracks.addSample('a', { timeSeconds: 50, position: [1, 0] })
    byId.get('a')!.trail.headSeconds = 50
    tracks.addSample('a', { timeSeconds: 50, position: [2, 0] })
    expect(byId.get('a')!.trail.headSeconds).toBeNaN()
  })

  it('is empty before the track starts', () => {
    const trails = new TrackTrails({ seconds: 100 })
    const track = new Track()

    track.add({ timeSeconds: 500, position: [0, 0] })
    const trail = trails.add('red')

    lay(trails, trail, track, 100)
    expect(trail.line.segmentCount).toBe(0)
  })
})

describe('Tracks', () => {
  const model = new Mesh(new BoxGeometry(1, 2, 1), new MeshBasicMaterial())

  it('makes an object on its first sample and removes it', () => {
    const tracks = new Tracks({ model, clock: new TrackClock({ timeSeconds: 5 }), interpolation: 'linear' })

    tracks.addSample('a', { timeSeconds: 0, position: [0, 0] })
    tracks.addSample('a', { timeSeconds: 10, position: [1, 0] })
    tracks.add('b', { color: 'red' })
    expect(tracks.size).toBe(2)
    expect(tracks.getState('a')?.longitudeDegrees).toBeCloseTo(0.5, 6)
    expect(tracks.getState('b')).toBeNull()
    expect(tracks.remove('a')).toBe(true)
    expect([...tracks.ids]).toEqual(['b'])
  })

  it('keeps each object its own colour as others are removed', () => {
    const tracks = new Tracks({ model })
    const colors = { red: 0xff0000, green: 0x00ff00, blue: 0x0000ff, white: 0xffffff }

    for (const [id, color] of Object.entries(colors)) tracks.add(id, { color })

    tracks.remove('red')
    tracks.remove('blue')
    tracks.setColor('white', 0xff00ff)
    const { objects, instances } = tracks as unknown as { objects: Array<{ id: string }>; instances: GeographicInstances }
    const drawn = objects.map(({ id }, index) => {
      const color = new Color()

      instances.getMeshes()[0]!.getColorAt(index, color)

      return [id, color.getHex()]
    })

    expect(drawn).toEqual([
      ['white', 0xff00ff],
      ['green', 0x00ff00],
    ])
  })

  it('gives a camera target that holds while the object is gone', () => {
    const tracks = new Tracks({ model })
    const target = tracks.target('a') as () => unknown

    expect(target()).toBeNull()
    tracks.addSample('a', { timeSeconds: 0, position: [3, 4, 5] })
    const position = target() as number[]

    expect(position[0]).toBeCloseTo(3, 9)
    expect(position[2]).toBe(5)
  })
})

/** The parts of a frame a `Tracks` reads, over terrain of one height or none in view. */
const createHost = (tracks: Tracks, metersPerPixel: number) => {
  const terrain = { visibleTilesVersion: 1, height: null as number | null, sampleElevation: () => terrain.height }
  const updates: Array<(frame: PluginFrame) => boolean> = []
  const camera = new PerspectiveCamera(90, 1, 1, 1e8)
  const earth = {
    terrain,
    view: new ViewMorph(),
    requestFrame: () => {},
    camera: { viewportHeightPixels: 100, toScenePosition: (_position: unknown, target: Vector3) => target.set(0, 0, -metersPerPixel * 50) },
  }

  camera.updateMatrixWorld()
  tracks.install({ earth, addObject: () => {}, onUpdate: (update: () => boolean) => updates.push(update), onDispose: () => {} } as unknown as PluginContext)
  const place = vi.spyOn(tracks as unknown as { place(): void }, 'place')

  return { terrain, place, update: () => updates[0]!({ earth, camera, deltaSeconds: 0.016 } as unknown as PluginFrame) }
}

describe('Tracks on the screen', () => {
  const model = new Mesh(new BoxGeometry(1, 2, 1), new MeshBasicMaterial())

  it('draws a climb on the spot from nearby, and waits for one too small to see from afar', () => {
    for (const [metersPerPixel, times] of [
      [0.1, 1],
      [1000, 0],
    ] as const) {
      const clock = new TrackClock({ playing: false })
      const tracks = new Tracks({ model, clock, interpolation: 'linear' })

      tracks.addSample('lift', { timeSeconds: 0, position: [0, 0, 0] })
      tracks.addSample('lift', { timeSeconds: 10, position: [0, 0, 100] })
      const { place, update } = createHost(tracks, metersPerPixel)

      update()
      place.mockClear()
      clock.seek(0.5)
      update()
      expect(place).toHaveBeenCalledTimes(times)
    }
  })

  it('leaves an object that is not shown where it is', () => {
    const tracks = new Tracks({ model, clock: new TrackClock({ playing: false }), heightReference: 'ground', showOutsideSamples: false })

    tracks.addSample('gone', { timeSeconds: -500, position: [0, 0] })
    const { place, update } = createHost(tracks, 1)

    update()
    place.mockClear()
    update()
    expect(place).not.toHaveBeenCalled()
  })

  it('stands on the ground once it is seen, from afar and with the clock stopped too', () => {
    const tracks = new Tracks({ model, clock: new TrackClock({ playing: false }), heightReference: 'ground' })

    tracks.addSample('a', { timeSeconds: 0, position: [3, 4, 5] })
    const { terrain, update } = createHost(tracks, 1000)
    const target = tracks.target('a') as () => number[]

    update()
    expect(target()[2]).toBe(5)
    terrain.height = 700
    terrain.visibleTilesVersion++
    update()
    expect(target()[2]).toBe(705)
    // Finer terrain: read again in its turn, asking for the frames until then.
    terrain.height = 720
    terrain.visibleTilesVersion++
    expect(update()).toBe(true)
    for (let frame = 0; frame < 20; frame++) update()

    expect(target()[2]).toBe(725)
    expect(update()).toBe(false)
    // Off the screen the last height stays.
    terrain.height = null
    terrain.visibleTilesVersion++
    for (let frame = 0; frame < 20; frame++) update()

    expect(target()[2]).toBe(725)
  })
})
