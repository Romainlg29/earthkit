import { Clouds, StormClouds, type CloudBand } from '@earthkit/clouds'
import type { EarthPlugin, PluginContext, PluginFrame } from '@earthkit/globe/plugin'
import { PerspectiveCamera, Vector3 } from 'three'
import { geodeticToEarthCentered } from '@earthkit/globe/geodesy'
import { describe, expect, it } from 'vitest'

import {
  frontBandsAt,
  FrontClouds,
  resolveFrontSettings,
  resolveStormSettings,
  squallLine,
  Storm,
  type FrontCloudsOptions,
  type StormSettings,
} from '../src/index.js'

const BREST: [number, number] = [-4.5, 48.4]

const place = (longitudeDegrees: number, latitudeDegrees: number): Vector3 => {
  const centered = [0, 0, 0]

  geodeticToEarthCentered((longitudeDegrees * Math.PI) / 180, (latitudeDegrees * Math.PI) / 180, 0, centered)

  return new Vector3().fromArray(centered)
}

/** A plugin on an earth whose date the test turns, from `startSeconds`. */
const install = (plugin: EarthPlugin, startSeconds = 0) => {
  const earth = { date: new Date(0), requestFrame: () => {} }
  const camera = new PerspectiveCamera()
  let onUpdate = (_frame: PluginFrame): boolean => false
  let dispose = (): void => {}

  void plugin.install({
    earth,
    onUpdate: (callback: typeof onUpdate) => void (onUpdate = callback),
    onDispose: (callback: () => void) => void (dispose = callback),
  } as unknown as PluginContext)
  const turn = (seconds: number): boolean => {
    earth.date = new Date(seconds * 1000)

    return onUpdate({ earth, deltaSeconds: 0.5, morph: 0, camera, renderer: { toneMappingExposure: 1 } } as unknown as PluginFrame)
  }

  turn(startSeconds)

  return { turn, dispose: () => dispose() }
}

const installedStorm = (settings: StormSettings, startSeconds: number): Storm => {
  const storm = new Storm(new StormClouds(), settings)

  install(storm, startSeconds)

  return storm
}

const installed = (clouds: Clouds, options: Partial<FrontCloudsOptions> = {}, startSeconds = 0) => {
  const front = new FrontClouds(clouds, { position: BREST, ...options })
  const { turn, dispose } = install(front, startSeconds)
  const bands = (): CloudBand[] => [...(clouds as unknown as { shading: { bands: { bands: Set<CloudBand> } } }).shading.bands.bands]

  return { front, turn, bands, dispose }
}

describe('FrontClouds', () => {
  it('gives each layer the clouds of its height: cirrus farthest ahead of a warm front, clear air behind a cold one', () => {
    const farthest = [900, 4500, 9000].map(altitudeMeters => frontBandsAt('warm', altitudeMeters)[0]!.endMeters)

    expect(farthest).toEqual([...farthest].sort((left, right) => left - right))
    expect(installed(new Clouds({ altitudeMeters: 9000 }), { kind: 'warm' }).front.inspect().deck).toBe('high')

    const [behind, along] = installed(new Clouds({ altitudeMeters: 1200 })).bands()

    expect(behind!.endMeters).toBeLessThan(0)
    expect(behind!.coverage).toBeLessThan(0.1)
    expect(along!.coverage).toBeGreaterThan(0.9)
  })

  it('moves with the date at its speed, comes back with it, and stands still at 0', () => {
    const { front, turn, bands } = installed(new Clouds(), { headingDegrees: 90, speedMetersPerSecond: 10 })
    const start = bands()[0]!.position.clone()

    expect(turn(3600)).toBe(true)
    expect(bands()[0]!.position.distanceTo(start) / 36_000).toBeCloseTo(1, 2)
    expect(front.inspect().longitudeDegrees).toBeGreaterThan(BREST[0])
    expect(front.inspect().headingDegrees).toBeCloseTo(90, 0)
    turn(0)
    expect(bands()[0]!.position.distanceTo(start)).toBeLessThan(10)
    expect(installed(new Clouds(), { speedMetersPerSecond: 0 }).turn(10)).toBe(false)
  })

  it('changes its bands with its kind, keeps them otherwise, and takes them with it', () => {
    const { front, turn, bands, dispose } = installed(new Clouds())
    const [band] = bands()

    front.setSettings({ position: BREST, headingDegrees: 45, lengthMeters: 400_000 })
    turn(1)
    expect(bands()[0]).toBe(band)
    expect(band).toMatchObject({ halfLengthMeters: 200_000 })
    front.setSettings({ position: BREST, kind: 'warm' })
    turn(2)
    expect(bands()[0]).toBe(band)
    expect(bands().map(({ strength }) => strength)).toEqual([1, 0])
    dispose()
    expect(bands()).toHaveLength(0)
  })

  it('asks for a frame more as its bands change, standing still too: its layer may have read them already', () => {
    const { front, turn } = installed(new Clouds(), { speedMetersPerSecond: 0 })

    expect(turn(1)).toBe(false)
    front.setSettings({ position: BREST, speedMetersPerSecond: 0, headingDegrees: 10 })
    expect(turn(1)).toBe(true)
    expect(turn(1)).toBe(false)
  })

  it('has the clouds of another height when its layer moves there', () => {
    const clouds = new Clouds({ altitudeMeters: 1200 })
    const { front, turn, bands } = installed(clouds)

    clouds.setSettings({ altitudeMeters: 9000 })
    turn(1)
    expect(front.inspect().deck).toBe('high')
    expect(bands().map(band => band.coverage)).toEqual(frontBandsAt('cold', 9000).map(band => band.coverage))
  })
})

describe('the parts of a front', () => {
  it('are together at their date, whenever each is added or changed', () => {
    const settings = { position: BREST, date: new Date(0), headingDegrees: 90, speedMetersPerSecond: 12 }
    const early = installed(new Clouds(), settings)

    early.turn(36_000)
    const late = installed(new Clouds(), settings, 36_000)

    expect(late.front.inspect()).toEqual(early.front.inspect())
    expect(late.front.inspect().longitudeDegrees).toBeGreaterThan(BREST[0] + 5)

    for (const { front, turn } of [early, late]) {
      front.setSettings({ ...settings, headingDegrees: 100 })
      turn(36_000)
    }

    const { longitudeDegrees, latitudeDegrees } = early.front.inspect()
    const storms = squallLine({ ...settings, headingDegrees: 100 }).map(storm => installedStorm(storm, 36_000).inspect())

    const middle = place(longitudeDegrees, latitudeDegrees)
    const [first, last] = [storms[0]!, storms[7]!].map(storm => place(storm.longitudeDegrees, storm.latitudeDegrees)) as [Vector3, Vector3]

    // Half the line to each side, within its scatter.
    expect(Math.abs(first.distanceTo(middle) - 31_500)).toBeLessThan(5000)
    expect(Math.abs(last.distanceTo(middle) - 31_500)).toBeLessThan(5000)
    expect(late.front.inspect().longitudeDegrees).toBeCloseTo(longitudeDegrees)
  })

  it('stay as far apart along a long line far north, a day later', () => {
    const settings = { position: [10, 60] as [number, number], date: new Date(0), headingDegrees: 0, lengthMeters: 700_000 }
    const line = squallLine(settings)
    const lengthAt = (seconds: number): number => {
      const [first, last] = [line[0]!, line[7]!].map(storm => installedStorm(storm, seconds).inspect())

      return place(first!.longitudeDegrees, first!.latitudeDegrees).distanceTo(place(last!.longitudeDegrees, last!.latitudeDegrees))
    }

    expect(lengthAt(86_400) / lengthAt(0)).toBeGreaterThan(0.96)
  })

  it('go by the date alone: the frames of the one mounted first do not carry it ahead', () => {
    const settings = { position: BREST, date: new Date(0) }
    const early = installed(new Clouds(), settings, 3600)

    for (let frame = 0; frame < 100; frame++) early.turn(3600)

    expect(early.turn(3600)).toBe(false)
    expect(early.front.inspect()).toEqual(installed(new Clouds(), settings, 3600).front.inspect())
    early.turn(Number.NaN)
    expect(early.front.inspect()).toEqual(installed(new Clouds(), settings, 3600).front.inspect())
  })
})

describe('a front’s settings', () => {
  it('state the fix for a value out of range, or a layer of storms', () => {
    expect(() => new FrontClouds(new StormClouds(), { position: BREST })).toThrow(/<SquallLine>/)
    expect(() => resolveFrontSettings({ position: BREST, date: new Date('soon') })).toThrow(/valid Date/)
    expect(() => resolveFrontSettings({ position: [0, 100] })).toThrow(/position must be/)
    expect(() => resolveFrontSettings({ position: BREST, kind: 'occluded' as 'warm' })).toThrow(/'cold' or 'warm'/)
    expect(() => resolveFrontSettings({ position: BREST, speedMetersPerSecond: -1 })).toThrow(/speedMetersPerSecond/)
  })
})

describe('squallLine', () => {
  it('stands up to 8 different storms along the front, square to its heading, moving with it', () => {
    // Heading north: the line runs east and west.
    const storms = squallLine({ position: BREST, headingDegrees: 0, speedMetersPerSecond: 15, rain: 0.8 })
    const longitudes = storms.map(storm => storm.position[0])
    const latitudes = storms.map(storm => storm.position[1])

    expect(storms).toHaveLength(8)
    expect(longitudes).toEqual([...longitudes].sort((left, right) => left - right))
    // 63 km at 48° N, give or take its scatter.
    expect((longitudes.at(-1)! - longitudes[0]!) * 73.8).toBeGreaterThan(55)
    expect((longitudes.at(-1)! - longitudes[0]!) * 73.8).toBeLessThan(71)
    expect(Math.max(...latitudes) - Math.min(...latitudes)).toBeLessThan(0.1)
    expect(new Set(storms.map(storm => storm.topMeters)).size).toBe(8)
    for (const storm of storms) {
      expect(() => resolveStormSettings(storm)).not.toThrow()
      expect(storm).toMatchObject({ windMetersPerSecond: 15, rain: 0.8, matureSeconds: Infinity })
      expect(storm.windDirectionDegrees! / 180).toBeCloseTo(1, 1)
    }

    expect(squallLine({ position: BREST, headingDegrees: 0, speedMetersPerSecond: 15, rain: 0.8 })).toEqual(storms)
  })

  it('takes any size a storm does, and names what it does not', () => {
    for (const settings of [{ topMeters: 2000 }, { radiusMeters: 30_000 }, { radiusMeters: 500 }]) {
      for (const storm of squallLine({ position: BREST, ...settings })) expect(() => resolveStormSettings(storm)).not.toThrow()
    }

    expect(squallLine({ position: BREST, matureSeconds: undefined })[0]!.matureSeconds).toBe(Infinity)
    expect(() => squallLine({ position: BREST, lengthMeters: Infinity })).toThrow(/lengthMeters/)
  })

  it('has fewer on a short line, and spreads 8 over a long one', () => {
    expect(squallLine({ position: BREST, lengthMeters: 20_000 })).toHaveLength(3)
    const [first, last] = [squallLine({ position: [0, 0], headingDegrees: 0, lengthMeters: 700_000 })].flatMap(line => [line[0]!, line.at(-1)!])

    expect((last!.position[0] - first!.position[0]) * 111.2).toBeGreaterThan(600)
  })
})
