import { DataUtils, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { AtmosphereIlluminance } from '../src/atmosphere/AtmosphereIlluminance.js'
import { AtmosphereParameters } from '../src/atmosphere/AtmosphereParameters.js'
import { STAND_IN_SKY_FADE_MILLISECONDS, StandInSky } from '../src/atmosphere/StandInSky.js'
import { Atmosphere } from '../src/core/Atmosphere.js'

const parameters = new AtmosphereParameters()
const groundCamera = new Vector3(0, 0, parameters.bottomRadiusMeters + 100)

/**
 * The texel's rgb at a share of the azimuth from the sun (0 towards it, 1 away) and of the rows (0 the zenith, 0.5 the
 * horizon, 1 the nadir).
 */
function texel(sky: StandInSky, azimuth: number, zenith: number): [number, number, number] {
  const data = sky.texture.image.data as Uint16Array
  const { width, height } = sky.texture.image
  const offset = (Math.round(zenith * (height - 1)) * width + Math.round(azimuth * (width - 1))) * 4
  return [DataUtils.fromHalfFloat(data[offset]!), DataUtils.fromHalfFloat(data[offset + 1]!), DataUtils.fromHalfFloat(data[offset + 2]!)]
}

describe('StandInSky', () => {
  it('fills a blue day sky, brighter towards the sun near the horizon, dark at night', () => {
    const sky = new StandInSky(parameters)
    sky.update(groundCamera, Math.cos((60 * Math.PI) / 180), false, 0)
    const [red, green, blue] = texel(sky, 0.5, 0)
    expect(blue).toBeGreaterThan(green)
    expect(green).toBeGreaterThan(red)
    expect(red).toBeGreaterThan(0)
    // Just above the horizon: the haze's forward scattering towards the sun.
    expect(texel(sky, 0, 0.47)[1]).toBeGreaterThan(texel(sky, 1, 0.47)[1])
    // The ground where tiles are missing, lit by the sun.
    expect(texel(sky, 0.5, 0.75)[1]).toBeGreaterThan(0)

    const night = new StandInSky(parameters)
    night.update(groundCamera, Math.cos((110 * Math.PI) / 180), false, 0)
    expect(texel(night, 0.5, 0)[1]).toBeLessThan(blue * 1e-3)
  })

  it('sees the sun through the same air as the CPU transmittance', () => {
    const sky = new StandInSky(parameters)
    const illuminance = new AtmosphereIlluminance(parameters)
    for (const zenithDegrees of [0, 45, 80, 88]) {
      const cosine = Math.cos((zenithDegrees * Math.PI) / 180)
      sky.update(groundCamera, cosine, false, zenithDegrees * 1000)
      const expected = illuminance.getTransmittanceToSun(groundCamera.length(), cosine)
      expect(sky.sunTransmittance.value.y).toBeCloseTo(expected.y, 1)
      expect(Math.abs(sky.sunTransmittance.value.y / expected.y - 1)).toBeLessThan(0.05)
    }
  })

  it('shows until the textures are ready, then fades out over the fade time', () => {
    const sky = new StandInSky(parameters)
    expect(sky.update(groundCamera, 0.5, false, 0)).toBe(false)
    expect(sky.share.value).toBe(1)
    expect(sky.update(groundCamera, 0.5, true, 1000)).toBe(true)
    expect(sky.update(groundCamera, 0.5, true, 1000 + STAND_IN_SKY_FADE_MILLISECONDS / 2)).toBe(true)
    expect(sky.share.value).toBeCloseTo(0.5, 6)
    expect(sky.update(groundCamera, 0.5, true, 1000 + STAND_IN_SKY_FADE_MILLISECONDS)).toBe(false)
    expect(sky.share.value).toBe(0)
    expect(sky.active).toBe(false)
  })

  it('never shows when the textures are ready before its first frame (the cache)', () => {
    const sky = new StandInSky(parameters)
    expect(sky.update(groundCamera, 0.5, true, 0)).toBe(false)
    expect(sky.share.value).toBe(0)
  })

  it('refills for a climbing camera at most every 100 ms, and starts over after dispose', () => {
    const sky = new StandInSky(parameters)
    sky.update(groundCamera, 0.5, false, 0)
    const groundRadius = sky.radiusKilometers.value
    const high = new Vector3(0, 0, parameters.bottomRadiusMeters + 400_000)
    sky.update(high, 0.5, false, 50)
    expect(sky.radiusKilometers.value).toBe(groundRadius)
    sky.update(high, 0.5, false, 150)
    expect(sky.radiusKilometers.value).toBeCloseTo(high.length() / 1000, 6)

    sky.update(high, 0.5, true, 200)
    sky.update(high, 0.5, true, 200 + STAND_IN_SKY_FADE_MILLISECONDS)
    expect(sky.active).toBe(false)
    sky.dispose()
    expect(sky.share.value).toBe(1)
  })

  it('is off unless asked for', () => {
    expect(new Atmosphere().context.standInSky).toBeNull()
    expect(new Atmosphere({ standInSky: true }).context.standInSky).toBeInstanceOf(StandInSky)
  })
})
