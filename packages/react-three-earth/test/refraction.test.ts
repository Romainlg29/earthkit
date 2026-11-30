import { describe, expect, it } from 'vitest'

import { getRefractionRadians } from '../src/atmosphere/refraction.js'

const degrees = (value: number) => (value * Math.PI) / 180
const arcminutes = (radians: number) => (radians * 180 * 60) / Math.PI

describe('getRefractionRadians', () => {
  it('lifts a body at the horizon by about 34 arcminutes, at 10° by about 5, at the zenith by nothing', () => {
    expect(arcminutes(getRefractionRadians(0))).toBeCloseTo(34.5, 0)
    expect(arcminutes(getRefractionRadians(degrees(10)))).toBeCloseTo(5.3, 0)
    expect(arcminutes(getRefractionRadians(degrees(90)))).toBeLessThan(0.01)
  })

  it('weakens with the air thinning above the observer, and stays finite below the horizon', () => {
    expect(getRefractionRadians(0, 8.4) / getRefractionRadians(0)).toBeCloseTo(Math.exp(-1), 6)
    expect(Number.isFinite(getRefractionRadians(degrees(-5)))).toBe(true)
  })
})
