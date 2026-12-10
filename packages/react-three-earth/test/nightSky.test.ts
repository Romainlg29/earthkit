import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { getMoonPositionECEF, rotateECIToECEF } from '../src/atmosphere/ephemeris.js'
import { getMoonlightShare, NightSky } from '../src/atmosphere/NightSky.js'

const date = new Date('2024-01-26T06:00:00Z')

describe('NightSky, the Moon and the stars', () => {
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
})

describe('NightSky, moonlight by day and night', () => {
  it('leaves the moonlight out by day, and draws it brighter as the sun sinks, as the eye adapts', () => {
    const fullMoon = new Date('2024-01-25T17:54:00Z')
    const nightSky = new NightSky()

    nightSky.update(fullMoon)
    // The sun opposite the Moon: full.
    const sunDirection = nightSky.moonDirection.value.clone().negate()

    nightSky.update(fullMoon, sunDirection)
    const physical = getMoonlightShare(0, nightSky.moonPosition.value.length())

    const observer = new Vector3(6_378_137, 0, 0)

    nightSky.updateAdaptation(observer, new Vector3(1, 0, 0))
    expect(nightSky.drawnMoonlightShare).toBe(0)
    const elevation = (degrees: number) => new Vector3(Math.sin((degrees * Math.PI) / 180), Math.cos((degrees * Math.PI) / 180), 0)

    // Off at the start of dusk, until it would draw at a ten-thousandth of sunlight.
    nightSky.updateAdaptation(observer, elevation(-3))
    expect(nightSky.drawnMoonlightShare).toBe(0)
    nightSky.updateAdaptation(observer, elevation(-9))
    const dusk = nightSky.drawnMoonlightShare

    nightSky.updateAdaptation(observer, elevation(-30))
    const night = nightSky.drawnMoonlightShare

    expect(dusk).toBeGreaterThan(1e-4)
    expect(night).toBeGreaterThan(dusk)
    expect(night / physical).toBeCloseTo(4e3, 0)

    nightSky.moonlightIntensity.value = 0
    expect(nightSky.drawnMoonlightShare).toBe(0)
  })
})
