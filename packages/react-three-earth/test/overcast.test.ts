import { Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { getOvercastSkyIlluminance, OVERCAST_DIFFUSE_TRANSMITTANCE } from '../src/atmosphere/AtmosphereContext.js'
import type { SunAndSkyIlluminance } from '../src/atmosphere/AtmosphereIlluminance.js'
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

  it('clamps the drawn share of the clouds to 0..1, none by default', () => {
    const atmosphere = new Atmosphere({ cache: false })

    expect(atmosphere.drawnCloudShare).toBe(0)
    atmosphere.drawnCloudShare = 2
    expect(atmosphere.context.drawnCloudShare.value).toBe(1)
    atmosphere.drawnCloudShare = Number.NaN
    expect(atmosphere.drawnCloudShare).toBe(0)
  })

  it('dims the CPU skylight towards the deck’s share of the sun and sky, as the shaders do, and leaves the sun alone', () => {
    const atmosphere = new Atmosphere({ cache: false })

    atmosphere.context.sunDirection.value.set(1, 0, 0)
    const clear = (): SunAndSkyIlluminance => ({ sun: new Vector3(1.4, 1.4, 1.4), sky: new Vector3(0.1, 0.15, 0.2), skyAvailable: true })

    // The textures are not read back in a unit test: stand in for the lookups with a clear midday.
    vi.spyOn(atmosphere.illuminance, 'getSunAndSkyIlluminance').mockImplementation(() => clear())
    const position = new Vector3(6_378_137 + 100, 0, 0)

    expect(atmosphere.getSunAndSkyIlluminance(position).sky.toArray()).toEqual([0.1, 0.15, 0.2])
    atmosphere.sunOcclusion = 1
    const overcast = atmosphere.getSunAndSkyIlluminance(position)

    expect(overcast.sun.toArray()).toEqual([1.4, 1.4, 1.4])
    expect(overcast.sky.x).toBeCloseTo((0.1 + 1.4) * OVERCAST_DIFFUSE_TRANSMITTANCE, 6)
    expect(overcast.sky.z).toBeCloseTo((0.2 + 1.4) * OVERCAST_DIFFUSE_TRANSMITTANCE, 6)
  })

  it('takes the deck’s top in metres, and refuses one that is not finite', () => {
    const atmosphere = new Atmosphere({ cache: false })

    expect(atmosphere.overcastTopMeters).toBe(8000)
    atmosphere.overcastTopMeters = 4500
    expect(atmosphere.context.overcastTopKilometers.value).toBe(4.5)
    expect(() => (atmosphere.overcastTopMeters = Number.NaN)).toThrow(/overcastTopMeters/)
  })
})
