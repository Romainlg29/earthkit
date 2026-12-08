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

  it('never fades when the textures are ready before its first frame or soon after (the cache)', () => {
    const sky = new StandInSky(parameters)
    expect(sky.update(groundCamera, 0.5, true, 0)).toBe(false)
    expect(sky.share.value).toBe(0)
    const soon = new StandInSky(parameters)
    soon.update(groundCamera, 0.5, false, 0)
    expect(soon.update(groundCamera, 0.5, true, 100)).toBe(false)
    expect(soon.share.value).toBe(0)
  })

  it('keeps the ground light apart from the air, for the geometry in front of it', () => {
    const sky = new StandInSky(parameters)
    sky.update(groundCamera, 0.5, false, 0)
    const ground = (zenith: number) => {
      const data = sky.groundTexture.image.data as Uint16Array
      const { width, height } = sky.groundTexture.image
      return DataUtils.fromHalfFloat(data[(Math.round(zenith * (height - 1)) * width + Math.round(0.5 * (width - 1))) * 4 + 1]!)
    }
    expect(ground(0)).toBe(0)
    expect(ground(0.75)).toBeGreaterThan(0)
  })

  it('refills for a climbing camera at most every 100 ms, and starts over after dispose', () => {
    const sky = new StandInSky(parameters)
    sky.update(groundCamera, 0.5, false, 0)
    const groundRadius = sky.radiusKilometers.value
    const high = new Vector3(0, 0, parameters.bottomRadiusMeters + 400_000)
    // Held back by the interval: another frame is asked for, to refill once it has passed.
    expect(sky.update(high, 0.5, false, 50)).toBe(true)
    expect(sky.radiusKilometers.value).toBe(groundRadius)
    sky.update(high, 0.5, false, 150)
    expect(sky.radiusKilometers.value).toBeCloseTo(high.length() / 1000, 6)

    sky.update(high, 0.5, true, 200)
    sky.update(high, 0.5, true, 200 + STAND_IN_SKY_FADE_MILLISECONDS)
    expect(sky.active).toBe(false)
    sky.dispose()
    expect(sky.share.value).toBe(1)
  })

  it('is on by default, off when asked', () => {
    expect(new Atmosphere().context.standInSky).toBeInstanceOf(StandInSky)
    expect(new Atmosphere({ standInSky: false }).context.standInSky).toBeNull()
  })
})
