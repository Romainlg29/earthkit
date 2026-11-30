import { describe, expect, it } from 'vitest'

import { getOvercastSkyIlluminance, OVERCAST_DIFFUSE_TRANSMITTANCE } from '../src/atmosphere/AtmosphereContext.js'
import { Atmosphere } from '../src/core/Atmosphere.js'

describe('overcast (sunOcclusion)', () => {
  it('leaves the clear sky alone, and gives a full overcast the deck’s share of the sun and sky above it', () => {
    expect(getOvercastSkyIlluminance(0.2, 1, 1, 0)).toBe(0.2)
    expect(getOvercastSkyIlluminance(0.2, 1, 1, 1)).toBeCloseTo(1.2 * OVERCAST_DIFFUSE_TRANSMITTANCE, 12)
    expect(getOvercastSkyIlluminance(0.2, 1, 1, 0.5)).toBeCloseTo((0.2 + 1.2 * OVERCAST_DIFFUSE_TRANSMITTANCE) / 2, 12)
  })

  it('makes a bright day dimmer under a full overcast, and a surface facing down sees less of the deck', () => {
    // Midday: sunlight about ten times the skylight.
    expect(getOvercastSkyIlluminance(0.15, 1.4, 1, 1)).toBeLessThan(0.15 + 1.4)
    expect(getOvercastSkyIlluminance(0.075, 1.4, 0.5, 1)).toBeLessThan(getOvercastSkyIlluminance(0.15, 1.4, 1, 1))
  })

  it('clamps the atmosphere’s sunOcclusion to 0..1, and turns values that are not finite into 0', () => {
    const atmosphere = new Atmosphere({ cache: false })
    expect(atmosphere.sunOcclusion).toBe(0)
    atmosphere.sunOcclusion = 2
    expect(atmosphere.sunOcclusion).toBe(1)
    atmosphere.sunOcclusion = -1
    expect(atmosphere.sunOcclusion).toBe(0)
    atmosphere.sunOcclusion = Number.NaN
    expect(atmosphere.sunOcclusion).toBe(0)
    atmosphere.sunOcclusion = 0.6
    expect(atmosphere.context.sunOcclusion.value).toBe(0.6)
  })
})
