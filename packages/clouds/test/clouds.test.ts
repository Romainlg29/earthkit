import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import {
  cloudDiffuseTransmittance,
  cloudDriftMeters,
  cloudNearFade,
  Clouds,
  CLOUD_FADE_END_METERS,
  CLOUD_FADE_START_METERS,
  coverageThreshold,
  intersectCloudShell,
  MAXIMUM_SEED,
  noisePointForWind,
  resolveCloudState,
  WGS84_EQUATORIAL_RADIUS_METERS,
  WGS84_POLAR_RADIUS_METERS,
} from '../src/index.js'
import { FAR_LIGHT_STEPS, LIGHT_STEPS, lightStepStartKilometers } from '../src/cloudNodes.js'

const altitude = 3000
const radii = new Vector3(WGS84_EQUATORIAL_RADIUS_METERS + altitude, WGS84_EQUATORIAL_RADIUS_METERS + altitude, WGS84_POLAR_RADIUS_METERS + altitude)

describe('intersectCloudShell', () => {
  it('meets the shell top below a camera above it, looking down', () => {
    const origin = new Vector3(WGS84_EQUATORIAL_RADIUS_METERS + 10_000, 0, 0)
    const hit = intersectCloudShell(origin, new Vector3(-1, 0, 0), radii)

    expect(hit?.outside).toBe(true)
    expect(hit?.distance).toBeCloseTo(7000, 3)
  })

  it('meets the shell base above a camera under it, looking up', () => {
    const origin = new Vector3(0, 0, WGS84_POLAR_RADIUS_METERS + 100)
    const hit = intersectCloudShell(origin, new Vector3(0, 0, 1), radii)

    expect(hit?.outside).toBe(false)
    expect(hit?.distance).toBeCloseTo(2900, 3)
  })

  it('misses when looking away from the shell above it', () => {
    const origin = new Vector3(WGS84_EQUATORIAL_RADIUS_METERS + 10_000, 0, 0)

    expect(intersectCloudShell(origin, new Vector3(1, 0, 0), radii)).toBeNull()
    expect(intersectCloudShell(new Vector3(WGS84_EQUATORIAL_RADIUS_METERS * 3, 0, 0), new Vector3(0, 1, 0), radii)).toBeNull()
  })

  it('follows the ellipsoid: the shell is 21 km lower at the poles', () => {
    const atPole = intersectCloudShell(new Vector3(0, 0, 2e7), new Vector3(0, 0, -1), radii)
    const atEquator = intersectCloudShell(new Vector3(2e7, 0, 0), new Vector3(-1, 0, 0), radii)

    expect(atPole!.distance - atEquator!.distance).toBeCloseTo(WGS84_EQUATORIAL_RADIUS_METERS - WGS84_POLAR_RADIUS_METERS, 3)
  })
})

describe('cloud optics', () => {
  it('maps coverage to a falling noise threshold, 0.5 at half cover', () => {
    expect(coverageThreshold(0.5)).toBe(0.5)
    expect(coverageThreshold(0)).toBeGreaterThan(coverageThreshold(0.3))
    expect(coverageThreshold(1)).toBeLessThan(coverageThreshold(0.7))
  })

  it('lets all light through no cloud and less through thicker cloud', () => {
    expect(cloudDiffuseTransmittance(0)).toBe(1)
    expect(cloudDiffuseTransmittance(32)).toBeLessThan(cloudDiffuseTransmittance(4))
    expect(cloudDiffuseTransmittance(32)).toBeGreaterThan(0.1)
  })

  it('fades the shell out near the camera, either side', () => {
    expect(cloudNearFade(0)).toBe(0)
    expect(cloudNearFade(-CLOUD_FADE_START_METERS)).toBe(0)
    expect(cloudNearFade(CLOUD_FADE_END_METERS)).toBe(1)
    expect(cloudNearFade(-50_000)).toBe(1)
    const middle = cloudNearFade((CLOUD_FADE_START_METERS + CLOUD_FADE_END_METERS) / 2)

    expect(middle).toBeCloseTo(0.5, 5)
  })
})

describe('wind', () => {
  it('carries the clouds east: the noise seen at a longitude after the turn is the one from west of it before', () => {
    const angle = 0.1
    const east = new Vector3(Math.cos(angle), Math.sin(angle), 0)
    const read = noisePointForWind(east, angle, new Vector3())

    expect(read.x).toBeCloseTo(1, 12)
    expect(read.y).toBeCloseTo(0, 12)
  })

  it('blows by the change of the date, so scrubbing the time of day moves the clouds and scrubbing back returns them', () => {
    const forward = cloudDriftMeters(10, 0.016, 6 * 3600, 0)

    expect(forward).toBe(216_000)
    expect(forward + cloudDriftMeters(10, 0.016, -6 * 3600, 0)).toBe(0)
  })

  it('blows by the frame time while the date stays, and takes it into account at the next change', () => {
    // A clock ticking once a second at 60 frames per second: 59 frames by frame time, then the tick.
    let free = 0

    for (let frame = 0; frame < 59; frame++) free += cloudDriftMeters(10, 1 / 60, null, free)

    expect(free).toBeCloseTo(59 / 6, 9)
    expect(free + cloudDriftMeters(10, 1 / 60, 1, free)).toBeCloseTo(10, 9)
    // A pause (a hidden tab) is no frame time.
    expect(cloudDriftMeters(10, 5, null, 0)).toBe(0)
  })
})

describe('settings', () => {
  it('fills in the defaults with no input', () => {
    const state = resolveCloudState({})

    expect(state).toMatchObject({
      altitudeMeters: 3000,
      coverage: 0.5,
      densityScale: 1,
      windMetersPerSecond: 0,
      windFollowsDate: true,
      seed: 1,
      cloudType: 'varied',
      shadows: true,
      thicknessMeters: 1500,
    })
    expect(new Clouds({ quality: 'low' }).inspect()).toMatchObject({ coverage: 0.5, quality: 'low' })
  })

  it('throws errors that state the fix, and keeps the previous settings', () => {
    expect(() => resolveCloudState({ coverage: 1.5 })).toThrow(/coverage must be between 0 \(clear\) and 1 \(overcast\)/)
    expect(() => resolveCloudState({ altitudeMeters: 50_000 })).toThrow(/altitudeMeters must be between 100 and 20000/)
    expect(() => resolveCloudState({ densityScale: -1 })).toThrow(/densityScale must be 0 or more/)
    expect(() => resolveCloudState({ seed: 1.5 })).toThrow(/seed must be an integer from 0/)
    expect(() => resolveCloudState({ seed: MAXIMUM_SEED + 1 })).toThrow(/seed must be an integer from 0/)
    expect(() => resolveCloudState({ cloudType: 'nimbus' as unknown as 'stratus' })).toThrow(
      /cloudType must be 'varied' or one of 'cirrus', 'stratus', 'stratocumulus', 'cumulus'/,
    )
    expect(resolveCloudState({ cloudType: 'stratus' }).cloudType).toBe('stratus')
    expect(() => resolveCloudState({ shadows: 'yes' as unknown as boolean })).toThrow(/shadows must be true or false/)
    expect(() => resolveCloudState({ windFollowsDate: 1 as unknown as boolean })).toThrow(/windFollowsDate must be true or false/)
    expect(() => resolveCloudState({ thicknessMeters: -1 })).toThrow(/thicknessMeters must be between 0 \(a flat sheet\) and 10000/)
    expect(() => resolveCloudState({ cloudSizeMeters: 100 })).toThrow(/cloudSizeMeters must be at least 500/)
    expect(() => resolveCloudState({ weatherSizeMeters: 10_000, cloudSizeMeters: 20_000 })).toThrow(/weatherSizeMeters must be at least cloudSizeMeters/)
    expect(() => new Clouds({ name: '' })).toThrow(/non-empty `name`/)
    expect(() => new Clouds({ quality: 'medium' as 'high' })).toThrow(/quality must be 'auto', 'ultra', 'high' or 'low'/)
    const clouds = new Clouds({ coverage: 0.3 })

    expect(() => clouds.setSettings({ coverage: 2 })).toThrow()
    expect(clouds.state.coverage).toBe(0.3)
    clouds.setSettings({ ...clouds.settings, altitudeMeters: 6000 })
    expect(clouds.state).toMatchObject({ coverage: 0.3, altitudeMeters: 6000 })
  })
})

describe('the light march', () => {
  it('steps geometrically from the lit point to the same reach at any step count', () => {
    const near = [0, 1, 2, 3, 4, 5, 6].map(index => lightStepStartKilometers(index, LIGHT_STEPS))
    const far = [0, 1, 2].map(index => lightStepStartKilometers(index, FAR_LIGHT_STEPS))

    expect(near[0]).toBe(0)
    expect(near[6]).toBeCloseTo(2.5, 9)
    expect((near[2]! - near[1]!) / (near[1]! - near[0]!)).toBeCloseTo(1.9, 9)
    expect(far[2]).toBeCloseTo(near[6]!, 9)
    expect(far[1]).toBeCloseTo(near[LIGHT_STEPS / FAR_LIGHT_STEPS]!, 9)
  })
})
