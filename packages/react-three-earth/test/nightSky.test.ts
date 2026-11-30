import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { getMoonPositionECEF, rotateECIToECEF } from '../src/atmosphere/ephemeris.js'
import { getMoonlightShare, NightSky } from '../src/atmosphere/NightSky.js'

describe('NightSky', () => {
  const date = new Date('2024-01-26T06:00:00Z')

  it('places the Moon at its ECEF position for the date', () => {
    const nightSky = new NightSky()
    nightSky.update(date)
    expect(nightSky.moonPosition.value.distanceTo(getMoonPositionECEF(date))).toBeLessThan(1e-6)
  })

  it('turns ECEF directions back to the inertial frame, where the stars are fixed', () => {
    const nightSky = new NightSky()
    nightSky.update(date)
    const inertial = new Vector3(0.3, -0.5, 0.81).normalize()
    const earthFixed = rotateECIToECEF(inertial.clone(), date)
    const back = earthFixed.applyMatrix3(nightSky.celestialRotation.value)
    expect(back.distanceTo(inertial)).toBeLessThan(1e-9)
  })

  it('keeps the star intensity and map it was given', () => {
    expect(new NightSky().starIntensity.value).toBe(1)
    expect(new NightSky({ starIntensity: 0 }).starIntensity.value).toBe(0)
    expect(new NightSky().starMap).toBeNull()
  })

  it('gives the full moon about 2.5 millionths of sunlight, half that near the quarters, none at new moon', () => {
    const full = getMoonlightShare(0, 384_400)
    expect(full).toBeGreaterThan(2.2e-6)
    expect(full).toBeLessThan(2.7e-6)
    expect(getMoonlightShare(Math.PI / 2, 384_400) / full).toBeGreaterThan(0.2)
    expect(getMoonlightShare(Math.PI / 2, 384_400) / full).toBeLessThan(0.6)
    expect(getMoonlightShare(Math.PI, 384_400)).toBe(0)
    // Closer is brighter, by the inverse square.
    expect(getMoonlightShare(0, 363_300) / full).toBeCloseTo((384_400 / 363_300) ** 2, 6)
  })

  it('draws the moonlight at its physical share by day, and brighter as the sun sinks, as the eye adapts', () => {
    const fullMoon = new Date('2024-01-25T17:54:00Z')
    const nightSky = new NightSky()
    const sunDirection = nightSky.moonPosition.value.clone()
    nightSky.update(fullMoon)
    // The sun opposite the Moon: full.
    sunDirection.copy(nightSky.moonDirection.value).negate()
    nightSky.update(fullMoon, sunDirection)
    const physical = nightSky.drawnMoonlightShare
    expect(physical).toBeGreaterThan(2e-6)

    const observer = new Vector3(6_378_137, 0, 0)
    nightSky.updateAdaptation(observer, new Vector3(1, 0, 0))
    expect(nightSky.drawnMoonlightShare).toBeCloseTo(physical, 12)
    const elevation = (degrees: number) => new Vector3(Math.sin((degrees * Math.PI) / 180), Math.cos((degrees * Math.PI) / 180), 0)
    nightSky.updateAdaptation(observer, elevation(-6))
    const dusk = nightSky.drawnMoonlightShare
    nightSky.updateAdaptation(observer, elevation(-30))
    const night = nightSky.drawnMoonlightShare
    expect(dusk).toBeGreaterThan(physical * 10)
    expect(night).toBeGreaterThan(dusk)
    expect(night).toBeCloseTo(physical * 4e3, 8)

    nightSky.moonlightIntensity.value = 0
    expect(nightSky.drawnMoonlightShare).toBe(0)
  })
})
