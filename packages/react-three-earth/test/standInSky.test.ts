import { DataUtils, Vector3 } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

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
const texel = (sky: StandInSky, azimuth: number, zenith: number): [number, number, number] => {
  const data = sky.texture.image.data as Uint16Array
  const { width, height } = sky.texture.image
  const offset = (Math.round(zenith * (height - 1)) * width + Math.round(azimuth * (width - 1))) * 4

  return [DataUtils.fromHalfFloat(data[offset]!), DataUtils.fromHalfFloat(data[offset + 1]!), DataUtils.fromHalfFloat(data[offset + 2]!)]
}

/** An atmosphere whose loads wait for the test, recording what each was given. */
class ManualAtmosphere extends Atmosphere {
  loads: { signal: AbortSignal; cache: unknown; precomputedTextures: unknown; finish: (ready: boolean) => void }[] = []

  protected override generate(_renderer: WebGPURenderer, signal: AbortSignal): Promise<boolean> {
    this.generationRunning = true

    return new Promise(resolve => {
      this.loads.push({
        signal,
        cache: this.cache,
        precomputedTextures: this.precomputedTextures,
        finish: ready => {
          if (!signal.aborted) {
            if (ready) this.context.texturesReady.value = 1

            this.generationRunning = false
          }

          resolve(ready && !signal.aborted)
        },
      })
    })
  }
}

describe('StandInSky, the day sky and fading out', () => {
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
})

describe('StandInSky, ground light and refills', () => {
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

describe('StandInSky, switching at run time', () => {
  it('turns off and on at run time without a new shader: off shows the scene as without one, on shows it again until ready', () => {
    const sky = new StandInSky(parameters)

    sky.update(groundCamera, 0.5, false, 0)
    sky.enabled = false
    expect(sky.share.value).toBe(0)
    expect(sky.update(groundCamera, 0.5, false, 50)).toBe(false)
    expect(sky.share.value).toBe(0)
    sky.enabled = true
    expect(sky.share.value).toBe(1)
    sky.update(groundCamera, 0.5, false, 100)
    expect(sky.share.value).toBe(1)
    // Ready already when turned back on: straight to the real sky, no fade of a stale stand-in.
    const ready = new StandInSky(parameters)

    ready.enabled = false
    ready.enabled = true
    expect(ready.update(groundCamera, 0.5, true, 0)).toBe(false)
    expect(ready.share.value).toBe(0)
  })

  it('shows again after restart, keeping its textures, and stays off when disabled', () => {
    const sky = new StandInSky(parameters)

    sky.update(groundCamera, 0.5, true, 0)
    expect(sky.share.value).toBe(0)
    const texture = sky.texture

    sky.restart()
    expect(sky.share.value).toBe(1)
    expect(sky.texture).toBe(texture)
    sky.enabled = false
    sky.restart()
    expect(sky.share.value).toBe(0)
  })

  it('follows atmosphere.standInSky, and warns when the atmosphere has none to turn on', () => {
    const atmosphere = new Atmosphere()

    atmosphere.standInSky = false
    expect(atmosphere.context.standInSky!.share.value).toBe(0)
    expect(atmosphere.standInSky).toBe(false)
    atmosphere.standInSky = true
    expect(atmosphere.context.standInSky!.share.value).toBe(1)
    const without = new Atmosphere({ standInSky: false })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    without.standInSky = true
    expect(without.standInSky).toBe(false)
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})

describe('Atmosphere.reload', () => {
  const renderer = { reversedDepthBuffer: true } as unknown as WebGPURenderer

  it('only sets the options before install', () => {
    const atmosphere = new ManualAtmosphere({ cache: false })

    atmosphere.reload({ precomputedTextures: 'atmosphere.bin.gz' })
    expect(atmosphere.ready).toBeNull()
    expect(atmosphere.loads).toHaveLength(0)
    atmosphere.install(renderer)
    expect(atmosphere.loads[0]!.precomputedTextures).toBe('atmosphere.bin.gz')
    expect(atmosphere.loads[0]!.cache).toBeNull()
  })

  it('loads again in place with the new options, cancelling a pending load and showing the stand-in again', async () => {
    const atmosphere = new ManualAtmosphere({ cache: false })
    const loads: boolean[] = []

    atmosphere.onLoad = ready => loads.push(ready)
    atmosphere.install(renderer)
    const first = atmosphere.ready!

    atmosphere.loads[0]!.finish(true)
    expect(await first).toBe(true)
    atmosphere.context.standInSky!.update(groundCamera, 0.5, true, 0)
    expect(atmosphere.context.standInSky!.share.value).toBe(0)

    const context = atmosphere.context

    atmosphere.reload({ precomputedTextures: 'atmosphere.bin.gz', keepSky: false })
    expect(atmosphere.context).toBe(context)
    expect(atmosphere.context.texturesReady.value).toBe(0)
    expect(atmosphere.context.standInSky!.share.value).toBe(1)
    expect(atmosphere.generating).toBe(true)
    expect(atmosphere.loads[1]!.precomputedTextures).toBe('atmosphere.bin.gz')

    // A reload while that one is pending cancels it; its end leaves the newer load running.
    const second = atmosphere.ready!

    atmosphere.reload({ precomputedTextures: null, cache: true, keepSky: false })
    expect(atmosphere.loads[1]!.signal.aborted).toBe(true)
    atmosphere.loads[1]!.finish(true)
    expect(await second).toBe(false)
    expect(atmosphere.generating).toBe(true)
    expect(atmosphere.context.texturesReady.value).toBe(0)
    expect(atmosphere.loads[2]!.precomputedTextures).toBeNull()
    expect(atmosphere.loads[2]!.cache).not.toBeNull()
    atmosphere.loads[2]!.finish(true)
    expect(await atmosphere.ready).toBe(true)
    expect(atmosphere.generating).toBe(false)
    await Promise.resolve()
    // The cancelled load is never reported: only the first and the last.
    expect(loads).toEqual([true, true])
  })
})
