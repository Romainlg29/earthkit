import { Mesh, BoxGeometry, MeshBasicMaterial } from 'three'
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

describe('TrackClock', () => {
  it('plays at its rate and starts again when looping', () => {
    const clock = new TrackClock({ range: [100, 200], rate: 10, loop: true })

    clock.tick(0)
    clock.tick(5000)
    expect(clock.timeSeconds).toBe(150)
    clock.tick(11_000)
    expect(clock.timeSeconds).toBe(110)
  })

  it('stops at the end of its range and plays again from the start', () => {
    const clock = new TrackClock({ range: [0, 10] })

    clock.tick(0)
    expect(clock.tick(20_000)).toBe(false)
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
    trails.begin(now)
    trails.extend(trail, track, createState(), now)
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
