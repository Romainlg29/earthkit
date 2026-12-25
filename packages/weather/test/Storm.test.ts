import { StormClouds, type CloudStorm } from '@earthkit/clouds'
import type { PluginContext, PluginFrame } from '@earthkit/globe/plugin'
import { PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { createStormAtAge, resolveStormSettings, Storm, stormAtAge, type StormOptions } from '../src/index.js'

const BASE_METERS = 1000
const OKLAHOMA: [number, number] = [-97.5, 35.4]
const at = (ageSeconds: number, settings = {}) =>
  stormAtAge(resolveStormSettings({ position: OKLAHOMA, ...settings }), BASE_METERS, ageSeconds, createStormAtAge())

/** A storm over an earth whose date the test turns, seen from the ground under it. */
const installed = (options: Partial<StormOptions> = {}) => {
  const storm = new Storm(new StormClouds(), { position: OKLAHOMA, ...options })
  const earth = { date: new Date(0), requestFrame: () => {} }
  const camera = new PerspectiveCamera()
  let onUpdate = (_frame: PluginFrame): boolean => false
  let dispose = (): void => {}

  const install = (): void =>
    storm.install({
      earth,
      onUpdate: (callback: typeof onUpdate) => void (onUpdate = callback),
      onDispose: (callback: () => void) => void (dispose = callback),
    } as unknown as PluginContext)

  install()
  const step = (deltaSeconds: number): boolean =>
    onUpdate({ earth, deltaSeconds, camera, morph: 0, renderer: { toneMappingExposure: 1 } } as unknown as PluginFrame)

  step(0)

  return {
    storm,
    camera,
    step,
    cloud: (storm as unknown as { cloud: CloudStorm }).cloud,
    dispose: () => dispose(),
    install,
    /** Turns the date to this many seconds from the start. */
    turn: (seconds: number): boolean => {
      earth.date = new Date(seconds * 1000)

      return step(0.016)
    },
  }
}

it('rounds its overshoot off under its layer’s ceiling, which would cut it flat', () => {
  const { storm, cloud, turn } = installed({ position: OKLAHOMA, topMeters: 13_500 })

  turn(1500)
  expect(storm.inspect().topMeters).toBeGreaterThan(14_000)
  expect(cloud.topMeters).toBe(14_000)
})

it('asks for a frame more as it changes or goes, and with a date of its own for none while nothing does', () => {
  const settings = { position: OKLAHOMA, date: new Date(0), ageSeconds: 1500, lightning: 0 }
  const { storm, step } = installed(settings)

  step(0.016)
  expect(step(0.016)).toBe(false)
  storm.setSettings({ ...settings, ageSeconds: -600 })
  expect(step(0.016)).toBe(true)
  expect(step(0.016)).toBe(false)
})

it('asks for its flashes’ frames only at the ages that have some, until the last thunder', () => {
  const settings = { position: OKLAHOMA, date: new Date(0) }
  const asksAt = (ageSeconds: number) => {
    const { step } = installed({ ...settings, ageSeconds })

    step(0.016)

    return step(0.016)
  }

  expect([300, 1500, 5000].map(ageSeconds => asksAt(ageSeconds))).toEqual([false, true, false])
  const { storm, step, camera, cloud } = installed({ ...settings, ageSeconds: 1500 })
  const heard = vi.fn()

  camera.position.copy(cloud.position)
  storm.addEventListener('thunder', heard)
  while (storm.inspect().flashes === 0) step(0.2)

  storm.setSettings({ ...settings, ageSeconds: 5000 })
  let frames = 0

  while (step(0.2) && frames < 5000) frames++

  expect(heard).toHaveBeenCalledOnce()
  expect(frames).toBeLessThan(5000)
})

it('is at rest once turned back to its first moment, though it had just flashed', () => {
  const { storm, step, turn } = installed({ date: new Date(0) })

  turn(1500)
  while (storm.inspect().flashes === 0) step(0.2)

  turn(0)
  expect(step(0.016)).toBe(false)
})

it('asks for a frame when put back, and goes on after one that took too long', () => {
  const dated = installed({ date: new Date(0), ageSeconds: 1500, lightning: 0 })

  dated.step(0.016)
  dated.dispose()
  dated.install()
  expect(dated.step(0.016)).toBe(true)
  expect(installed({ lightning: 0 }).step(1.5)).toBe(true)
})

describe('a storm’s life', () => {
  it('goes from a rising tower to rain, to a fading one, to its anvil alone', () => {
    // 11 km of tower at half of 25 m/s: 880 s, then 20 minutes, half an hour and an hour.
    expect([-1, 400, 1000, 3000, 5000, 8000].map(age => at(age).stage)).toEqual(['forming', 'cumulus', 'mature', 'dissipating', 'anvil', 'over'])
    expect(at(-1)).toMatchObject({ strength: 0, rain: 0, anvilThicknessMeters: 0 })
    expect(at(440)).toMatchObject({ strength: 1, topMeters: 6500, rain: 0, anvilRadiusMeters: 0 })
    expect(at(1500)).toMatchObject({ strength: 1, rain: 1 })
    // Overshooting its anvil while the updraft feeds it.
    expect(at(1500).topMeters).toBeGreaterThan(12_500)
    expect(at(1500).flashesPerMinute).toBeCloseTo(6.7, 1)
    expect(at(5000)).toMatchObject({ strength: 0, rain: 0, flashesPerMinute: 0 })
    expect(at(5000).anvilThicknessMeters).toBeGreaterThan(500)
    expect(at(8000).anvilThicknessMeters).toBe(0)
  })

  it.each([
    [{}, BASE_METERS],
    [{ topMeters: 2000, updraftMetersPerSecond: 60 }, BASE_METERS],
    [{ topMeters: 20_000, updraftMetersPerSecond: 1, matureSeconds: 0 }, BASE_METERS],
    [{ topMeters: 3000 }, 4000],
  ])('changes without a jump from one second to the next, and is nothing before it forms: %o', (settings, baseMeters) => {
    const resolved = resolveStormSettings({ position: OKLAHOMA, ...settings })
    const age = (ageSeconds: number) => stormAtAge(resolved, baseMeters, ageSeconds, createStormAtAge())

    for (let second = -300; second <= 0; second++) expect(age(second)).toMatchObject({ strength: 0, rain: 0, flashesPerMinute: 0, anvilThicknessMeters: 0 })

    for (let second = 0; second < 9000; second++) {
      const [now, next] = [age(second), age(second + 1)]

      expect(Math.abs(next.topMeters - now.topMeters)).toBeLessThan(60)
      expect(Math.abs(next.anvilThicknessMeters - now.anvilThicknessMeters)).toBeLessThan(20)
      expect(Math.abs(next.rain - now.rain)).toBeLessThan(0.05)
      expect(Math.abs(next.strength - now.strength)).toBeLessThan(0.02)
      expect(now.anvilTopMeters).toBeGreaterThan(baseMeters)
    }
  })

  it('has no anvil and ends with its tower at anvilRadiusMeters 0, and flashes at most 60 a minute', () => {
    expect(at(5000, { anvilRadiusMeters: 0 })).toMatchObject({ stage: 'over', anvilThicknessMeters: 0 })
    expect(at(1500, { topMeters: 16_000, lightning: 10 }).flashesPerMinute).toBe(60)
  })

  it('never ends with matureSeconds Infinity, and states the fix for a value out of range', () => {
    expect(at(1e7, { matureSeconds: Infinity })).toMatchObject({ stage: 'mature', strength: 1, rain: 1, anvilRadiusMeters: 60_000 })
    expect(() => resolveStormSettings({ position: [0, 95] })).toThrow(/position must be/)
    expect(() => resolveStormSettings({ position: OKLAHOMA, rain: 2 })).toThrow(/rain must be a number from 0 to 1/)
  })
})

describe('Storm', () => {
  it('ages and moves with the earth’s date, and back again', () => {
    const { storm, turn, cloud } = installed({ ageSeconds: 1200, windMetersPerSecond: 10 })
    const start = cloud.position.clone()

    turn(600)
    expect(storm.ageSeconds).toBeCloseTo(1800)
    expect(cloud.position.distanceTo(start)).toBeCloseTo(6000, -2)
    // From the west, 270: east.
    expect(storm.inspect().longitudeDegrees).toBeGreaterThan(-97.5)
    expect(storm.inspect().latitudeDegrees).toBeCloseTo(35.4)
    turn(0)
    expect(storm.ageSeconds).toBeCloseTo(1200)
    expect(cloud.position.distanceTo(start)).toBeLessThan(1)
  })

  it('ages by the frames while the date stands, and asks for no more once it is over', () => {
    const { storm, step, turn, cloud } = installed({ ageSeconds: 100 })

    for (let frame = 0; frame < 10; frame++) expect(step(0.1)).toBe(true)

    expect(storm.ageSeconds).toBeCloseTo(101)
    expect(cloud.strength).toBeGreaterThan(0)
    turn(20_000)
    expect(turn(20_000)).toBe(false)
    expect(storm.inspect().stage).toBe('over')
  })

  it('asks for no frame until it forms, and forms as the date comes', () => {
    const { storm, step, turn } = installed({ ageSeconds: -86_400 })

    expect(step(0.1)).toBe(false)
    expect(storm.inspect().stage).toBe('forming')
    expect(turn(86_460)).toBe(true)
    expect(storm.inspect().stage).toBe('cumulus')
  })
})

describe('Storm, changed as it lives', () => {
  it('takes a new age, place and wind from the next frame on, also when the date moves on after frames on a still one', () => {
    const { storm, step, turn, cloud } = installed({ windMetersPerSecond: 10 })

    for (let frame = 0; frame < 700; frame++) step(0.9)

    storm.setSettings({ position: OKLAHOMA, windMetersPerSecond: 10, ageSeconds: 1800 })
    step(0)
    turn(1)
    // Its age was set, its journey goes on: one second of it with the date.
    expect(storm.ageSeconds).toBeCloseTo(1801)
    storm.setSettings({ position: [10, 50], windMetersPerSecond: 10, ageSeconds: 1800 })
    turn(1000)
    expect(storm.inspect().longitudeDegrees).toBeCloseTo(10)
    turn(2000)
    const before = cloud.position.clone()

    storm.setSettings({ position: [10, 50], windMetersPerSecond: 30, windDirectionDegrees: 0, ageSeconds: 1800 })
    turn(2000)
    turn(2010)
    expect(cloud.position.distanceTo(before)).toBeCloseTo(300, -1)
  })

  it('starts over at the date it is given in the same tick, and copies its position', () => {
    const position: [number, number] = [10, 50]
    const { storm, turn } = installed({ position, ageSeconds: 600 })

    turn(3600)
    storm.restart()
    expect(turn(0)).toBe(true)
    expect(storm.ageSeconds).toBe(600)
    expect(storm.inspect().longitudeDegrees).toBeCloseTo(10)
    position[0] = 20
    storm.setSettings({ position, ageSeconds: 900 })
    turn(5000)
    expect(storm.ageSeconds).toBe(900)
    expect(storm.inspect().longitudeDegrees).toBeCloseTo(20)
  })
})

describe('Storm, its way over the globe', () => {
  it('keeps its age and its place while it is off the earth', () => {
    const { storm, step, turn, dispose, install } = installed({ ageSeconds: 100 })

    for (let frame = 0; frame < 600; frame++) step(0.9)

    dispose()
    install()
    turn(1000)
    turn(1001)
    expect(storm.ageSeconds).toBeCloseTo(641)
  })

  it('crosses the antimeridian and passes by the pole at the speed of its wind', () => {
    const { storm, turn, cloud } = installed({ position: [179.9, 89.9], windMetersPerSecond: 20, windDirectionDegrees: 225, matureSeconds: Infinity })

    for (let second = 600; second < 7200; second += 600) {
      const before = cloud.position.clone()

      turn(second)
      const moved = cloud.position.clone().sub(before)
      const { x, y } = cloud.position
      const east = new Vector3(-y, x, 0).normalize()
      const north = new Vector3().crossVectors(cloud.position, east).normalize()
      const heading = (Math.atan2(moved.dot(east), moved.dot(north)) * 180) / Math.PI

      expect(moved.length() / 12_000).toBeCloseTo(1, 1)
      // The way its anvil streams, too, turns as the great circle does.
      expect(Math.cos(((cloud.windDirectionDegrees + 180 - heading) * Math.PI) / 180)).toBeGreaterThan(0.7)
      expect(Math.abs(storm.inspect().longitudeDegrees)).toBeLessThanOrEqual(180)
    }
  })

  it('says once how thick its layer must be for it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { step } = installed({ topMeters: 16_000 })

    step(0.1)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('thicknessMeters={16250}'))
    warn.mockRestore()
  })
})

describe('Storm, its lightning and its end', () => {
  it('flashes while it rains, and thunders once the sound arrives', () => {
    const { storm, step, camera } = installed({ ageSeconds: 1500, matureSeconds: Infinity })
    const flashes: Vector3[] = []
    const distances: number[] = []

    storm.addEventListener('flash', ({ discharge }) => flashes.push(discharge.position))
    storm.addEventListener('thunder', ({ thunder }) => distances.push(thunder.distanceMeters))
    camera.position.copy((storm as unknown as { cloud: CloudStorm }).cloud.position)
    for (let frame = 0; frame < 1200; frame++) step(0.1)

    // Two minutes at 6.7 a minute.
    expect(flashes.length).toBeGreaterThan(6)
    expect(flashes.length).toBeLessThan(24)
    expect(distances.length).toBeGreaterThan(4)
    expect(storm.inspect().flashes).toBe(flashes.length)
  })

  it('flashes at random, each seed at its own times, through a change of its rain', () => {
    const startsOf = (seed: number): number[] => {
      const settings = { position: OKLAHOMA, ageSeconds: 1500, matureSeconds: Infinity, topMeters: 13_000, lightning: 5, seed }
      const { storm, step } = installed(settings)
      const starts: number[] = []
      let seconds = 0

      storm.addEventListener('flash', () => starts.push(seconds))
      for (let frame = 0; frame < 2400; frame++) {
        seconds = frame * 0.05
        // As an app that animates a setting does.
        storm.setSettings({ ...settings, rain: 0.5 + (frame % 2) * 0.1 })
        step(0.05)
      }

      return starts
    }

    const [first, second] = [startsOf(1), startsOf(2)]
    const fractions = first.map(start => start % 1)

    // 9.9 a minute times 5, over two minutes.
    expect(first.length).toBeGreaterThan(70)
    expect(first.length).toBeLessThan(125)
    expect(Math.max(...fractions) - Math.min(...fractions)).toBeGreaterThan(0.8)
    expect(first.filter(start => second.includes(start)).length).toBeLessThan(first.length / 4)
  })

  it('takes its cloud with it', () => {
    const { storm, dispose } = installed()
    const { storms } = (storm as unknown as { stormClouds: { stormShading: { storms: { storms: Set<CloudStorm> } } } }).stormClouds.stormShading.storms

    expect(storms.size).toBe(1)
    dispose()
    expect(storms.size).toBe(0)
  })
})
