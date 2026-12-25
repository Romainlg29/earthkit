import { StormClouds, type CloudStorm } from '@earthkit/clouds'
import type { PluginContext, PluginFrame } from '@earthkit/globe/plugin'
import { PerspectiveCamera, type Vector3 } from 'three'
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

  storm.install({
    earth,
    onUpdate: (callback: typeof onUpdate) => void (onUpdate = callback),
    onDispose: (callback: () => void) => void (dispose = callback),
  } as unknown as PluginContext)
  const step = (deltaSeconds: number): boolean =>
    onUpdate({ earth, deltaSeconds, camera, morph: 0, renderer: { toneMappingExposure: 1 } } as unknown as PluginFrame)

  step(0)

  return {
    storm,
    camera,
    step,
    cloud: (storm as unknown as { cloud: CloudStorm }).cloud,
    dispose: () => dispose(),
    /** Turns the date to this many seconds from the start. */
    turn: (seconds: number): boolean => {
      earth.date = new Date(seconds * 1000)

      return step(0.016)
    },
  }
}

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
  it('takes a new age, place and wind as they are, also when the date moves on after frames on a still one', () => {
    const { storm, step, turn, cloud } = installed({ windMetersPerSecond: 10 })

    for (let frame = 0; frame < 700; frame++) step(0.9)

    storm.setSettings({ position: OKLAHOMA, windMetersPerSecond: 10, ageSeconds: 1800 })
    turn(1)
    // Its age was set, its journey goes on: one second of it with the date.
    expect(storm.ageSeconds).toBeCloseTo(1801)
    storm.setSettings({ position: [10, 50], windMetersPerSecond: 10, ageSeconds: 1800 })
    turn(2)
    expect(storm.ageSeconds).toBeCloseTo(1802)
    expect(storm.inspect().latitudeDegrees).toBeCloseTo(50, 3)
    expect(storm.inspect().longitudeDegrees).toBeCloseTo(10, 3)
    turn(1000)
    const before = cloud.position.clone()

    storm.setSettings({ position: [10, 50], windMetersPerSecond: 30, windDirectionDegrees: 0, ageSeconds: 1800 })
    turn(1010)
    expect(cloud.position.distanceTo(before)).toBeCloseTo(300, -1)
    storm.restart()
    turn(1011)
    expect(storm.ageSeconds).toBeCloseTo(1801)
    expect(storm.inspect().longitudeDegrees).toBeCloseTo(10, 3)
  })

  it('crosses the antimeridian and passes by the pole at the speed of its wind', () => {
    const { storm, turn, cloud } = installed({ position: [179.9, 89.9], windMetersPerSecond: 20, windDirectionDegrees: 225, matureSeconds: Infinity })

    for (let second = 600; second < 7200; second += 600) {
      const before = cloud.position.clone()

      turn(second)
      expect(cloud.position.distanceTo(before) / 12_000).toBeCloseTo(1, 1)
      expect(Math.abs(storm.inspect().longitudeDegrees)).toBeLessThanOrEqual(180)
    }
  })

  it('says once how thick its layer must be for it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { step } = installed({ topMeters: 16_000 })

    step(0.1)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('thicknessMeters={15000}'))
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

  it('takes its cloud with it', () => {
    const { storm, dispose } = installed()
    const { storms } = (storm as unknown as { stormClouds: { stormShading: { storms: { storms: Set<CloudStorm> } } } }).stormClouds.stormShading.storms

    expect(storms.size).toBe(1)
    dispose()
    expect(storms.size).toBe(0)
  })
})
