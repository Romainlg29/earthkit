import { describe, expect, it } from 'vitest'

import { KOSCHMIEDER_CONSTANT } from '../src/atmosphere/air.js'
import { HeightFog } from '../src/atmosphere/HeightFog.js'

describe('HeightFog', () => {
  it('is off by default', () => {
    const fog = new HeightFog()

    expect(fog.enabled).toBe(false)
    expect(fog.extinctionPerKilometer.value).toBe(0)
    expect(fog.visibilityMeters).toBe(Infinity)
  })

  it('turns a visibility into an extinction by Koschmieder’s law, in kilometres', () => {
    const fog = new HeightFog({ visibilityMeters: 500, altitudeMeters: 400, scaleHeightMeters: 80 })

    expect(fog.enabled).toBe(true)
    expect(fog.extinctionPerKilometer.value).toBeCloseTo(KOSCHMIEDER_CONSTANT / 0.5, 12)
    expect(fog.visibilityMeters).toBeCloseTo(500, 9)
    expect(fog.altitudeKilometers.value).toBeCloseTo(0.4, 12)
    expect(fog.scaleHeightKilometers.value).toBeCloseTo(0.08, 12)
  })

  it('resets the missing fields on set, and keeps a scale height of a metre at least', () => {
    const fog = new HeightFog({ visibilityMeters: 500, altitudeMeters: 400 })

    fog.set({ scaleHeightMeters: 0 })
    expect(fog.enabled).toBe(false)
    expect(fog.altitudeMeters).toBe(0)
    expect(fog.scaleHeightMeters).toBeCloseTo(1, 12)
    fog.visibilityMeters = -1
    expect(fog.enabled).toBe(false)
  })

  it('falls back to the defaults for values that are not finite', () => {
    const fog = new HeightFog({ visibilityMeters: Number.NaN, altitudeMeters: Number.NaN, scaleHeightMeters: Number.POSITIVE_INFINITY })

    expect(fog.enabled).toBe(false)
    expect(fog.altitudeMeters).toBe(0)
    expect(fog.scaleHeightMeters).toBeCloseTo(100, 9)
  })
})
