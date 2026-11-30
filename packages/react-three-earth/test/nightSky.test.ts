import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { getMoonPositionECEF, rotateECIToECEF } from '../src/atmosphere/ephemeris.js'
import { NightSky } from '../src/atmosphere/NightSky.js'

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
})
