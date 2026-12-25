import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { StormClouds, type CloudStorm } from '../src/index.js'
import { CloudStorms, MOST_CLOUD_STORMS } from '../src/storms/CloudStorms.js'
import { TOWERS_REACH } from '../src/storms/stormShapes.js'
import { atmosphereUnder, install } from './installClouds.js'

const BASE_METERS = 1000
const EQUATOR = new Vector3(6_378_137, 0, 0)

/** A storm on the equator, at the camera `install` sets. */
const place = (storm: CloudStorm, eastMeters = 0): CloudStorm => {
  storm.position.copy(EQUATOR).setY(eastMeters)

  return storm
}

const layerOf = (storms: CloudStorms) => storms as unknown as { values: { x: number; y: number; z: number; w: number }[]; drawn: (CloudStorm | null)[] }

describe('placed storms', () => {
  it('stand on the layer’s base, in kilometres, and drift the way the wind aloft blows', () => {
    const storms = new CloudStorms()
    const storm = place(storms.create())

    Object.assign(storm, { topMeters: 12_000, anvilDriftMeters: 5000, windDirectionDegrees: 270 })
    storm.position.multiplyScalar(1.01) // its height does not count
    storms.update(BASE_METERS, EQUATOR)
    const [, foot, downwind] = layerOf(storms).values as unknown as [{ x: number }, { x: number; w: number }, { y: number; z: number; w: number }]

    expect(foot.x).toBeCloseTo(6379.137, 2)
    expect(foot.w).toBeCloseTo(11)
    // From the west, to the east: +y on the equator at 0° E.
    expect(downwind.y).toBeCloseTo(1)
    expect(downwind.z).toBeCloseTo(0)
    storm.windDirectionDegrees = 180
    storms.update(BASE_METERS, EQUATOR)
    expect(downwind.z).toBeCloseTo(1)
  })
})

describe('the storms a layer draws', () => {
  it('draw the nearest when there are too many, and count only what changed', () => {
    const storms = new CloudStorms()

    for (let index = 0; index < MOST_CLOUD_STORMS + 3; index++) place(storms.create(), (MOST_CLOUD_STORMS + 3 - index) * 20_000)

    expect(storms.update(BASE_METERS, EQUATOR)).toBe(true)
    const drawn = layerOf(storms)
      .drawn.map(storm => storm!.position.y / 20_000)
      .sort((first, second) => first - second)

    expect(drawn).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(storms.update(BASE_METERS, EQUATOR)).toBe(false)
  })

  it('leave out a storm not placed yet, or with a field that is not a number, and draw it once it is', () => {
    const storms = new CloudStorms()
    const storm = storms.create()

    storms.update(BASE_METERS, EQUATOR)
    expect(storms.count.value).toBe(0)
    place(storm).topMeters = Number.NaN
    storms.update(BASE_METERS, EQUATOR)
    expect(storms.count.value).toBe(0)
    storm.topMeters = 9000
    storms.update(BASE_METERS, EQUATOR)
    expect(storms.count.value).toBe(1)
    expect(storms.changes).toBeGreaterThan(0)
  })

  it('keep their own billows when another goes', () => {
    const storms = new CloudStorms()
    const [first, second] = [place(storms.create()), place(storms.create(), 40_000)]
    const billows = (index: number): number => layerOf(storms).values[index * 5 + 4]!.z

    storms.update(BASE_METERS, EQUATOR)
    const before = billows(1)

    expect(before).not.toBe(billows(0))
    first.dispose()
    storms.update(BASE_METERS, EQUATOR)
    expect(layerOf(storms).drawn[0]).toBe(second)
    expect(billows(0)).toBe(before)
  })

  it('are looked for as far as their flanking towers, and as their anvil’s rim', () => {
    const storms = new CloudStorms()
    const storm = place(storms.create())
    const reach = (): number => layerOf(storms).values[4]!.w

    storm.radiusMeters = 5000
    storms.update(BASE_METERS, EQUATOR)
    expect(reach()).toBeGreaterThan(5 * TOWERS_REACH)
    expect(reach()).toBeLessThan(16)
    Object.assign(storm, { anvilRadiusMeters: 30_000, anvilDriftMeters: 10_000 })
    storms.update(BASE_METERS, EQUATOR)
    expect(reach()).toBeGreaterThan(40)
  })
})

describe('the storms a layer looks for', () => {
  it('leave out a storm with nothing left of it', () => {
    const storms = new CloudStorms()
    const storm = place(storms.create())

    storm.strength = 0
    storms.update(BASE_METERS, EQUATOR)
    expect(storms.count.value).toBe(0)
    storm.anvilRadiusMeters = 20_000
    storms.update(BASE_METERS, EQUATOR)
    expect(storms.count.value).toBe(1)
    storm.dispose()
    storms.update(BASE_METERS, EQUATOR)
    expect(storms.count.value).toBe(0)
  })
})

describe('the sky a storm covers', () => {
  it('reaches under its flanking towers, upwind and not down, and goes before the storm has', () => {
    const storms = new CloudStorms()
    const storm = place(storms.create())
    const coverAt = (eastMeters: number): number => {
      storms.update(BASE_METERS, EQUATOR)

      return storms.coverAt(EQUATOR.clone().setY(eastMeters))
    }

    storm.radiusMeters = 5000
    expect(coverAt(0)).toBe(1)
    expect(coverAt(-5500)).toBeGreaterThan(0.1)
    expect(coverAt(8000)).toBeLessThanOrEqual(0)
    Object.assign(storm, { rain: 1, rainDriftMeters: 10_000 })
    expect(coverAt(10_000)).toBeGreaterThan(0.5)
    storm.rain = 0
    storm.strength = 0.1
    expect(coverAt(0)).toBeLessThanOrEqual(0)
  })
})

describe('StormClouds', () => {
  it('keeps the storms’ defaults for settings left out, and stays a layer of placed storms', () => {
    const clouds = new StormClouds({ altitudeMeters: 1500 })

    expect(clouds.state).toMatchObject({ altitudeMeters: 1500, thicknessMeters: 13_000, coverage: 1, cloudType: 'cumulus' })
    clouds.setSettings({ altitudeMeters: undefined, densityScale: 2 })
    expect(clouds.state).toMatchObject({ altitudeMeters: 1000, densityScale: 2 })
  })

  it('darkens the sky under a storm only, and draws nothing while empty', () => {
    const clouds = new StormClouds()
    const atmosphere = atmosphereUnder()
    const { update } = install(clouds, atmosphere)
    const { shading } = clouds as unknown as { shading: { coverage: { value: number } } }

    update()
    expect(shading.coverage.value).toBe(0)
    expect(atmosphere.sunOcclusion).toBe(0)
    const storm = place(clouds.createStorm())

    update()
    expect(shading.coverage.value).toBe(1)
    expect(atmosphere.sunOcclusion).toBeGreaterThan(0.9)
    place(storm, 50_000)
    update()
    expect(shading.coverage.value).toBe(1)
    expect(atmosphere.sunOcclusion).toBe(0)
  })

  it('redraws its shadow when a storm moves, not while it stands', () => {
    const clouds = new StormClouds()
    const { update } = install(clouds, atmosphereUnder())
    const { revision } = clouds as unknown as { revision: { value: number } }
    const storm = place(clouds.createStorm())

    update()
    update()
    const before = revision.value

    update()
    expect(revision.value).toBe(before)
    place(storm, 500)
    update()
    expect(revision.value).toBe(before + 1)
  })
})
