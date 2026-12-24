import { MathUtils, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { Clouds } from '../src/index.js'
import { atmosphereUnder, compile, type FakeAtmosphere, groundCamera, install } from './installClouds.js'

describe('the brightness of clouds that do not show', () => {
  it("is a thick deck's, darker than the atmosphere's own, and is put back on uninstall", () => {
    const brightnessUnder = (coverage: number, densityScale: number): number => {
      const atmosphere = atmosphereUnder()
      const { update, dispose } = install(new Clouds({ coverage, densityScale, cloudType: 'stratus' }), atmosphere)

      update()
      const brightness = atmosphere.context!.undrawnDeckBrightness.value

      dispose()
      expect(atmosphere.context!.undrawnDeckBrightness.value).toBe(1)

      return brightness
    }

    expect(brightnessUnder(0.9, 1.6)).toBeLessThan(0.7)
    expect(brightnessUnder(0.9, 1.6)).toBeLessThan(brightnessUnder(0.9, 1))
    expect(brightnessUnder(0.3, 0.5)).toBe(1)
  })
})

describe('climbing through stacked cloud layers', () => {
  it('changes the overcast gradually, with nothing dropped at a top', () => {
    const atmosphere: FakeAtmosphere = { sunOcclusion: 0, overcastTopMeters: 0, sunDirectionECEF: new Vector3(1, 0, 0) }
    const earth = { requestFrame: () => {}, atmosphere, date: new Date(0) }
    const camera = groundCamera()
    // The `rain` weather's two decks, and a layer without cover, as weathers without one above leave it.
    const layers = [
      new Clouds({ coverage: 0.9, altitudeMeters: 700, thicknessMeters: 2500, cloudType: 'stratus' }),
      new Clouds({ name: 'above', coverage: 0.8, altitudeMeters: 4000, thicknessMeters: 800, cloudType: 'stratus' }),
      new Clouds({ name: 'none', coverage: 0, altitudeMeters: 9000, thicknessMeters: 0, cloudType: 'cirrus' }),
    ].map(clouds => install(clouds, atmosphere, { earth, camera }))
    const occlusionAt = (heightMeters: number): number => {
      camera.position.set(6_378_137 + heightMeters, 0, 0)

      for (const layer of layers) layer.update()

      return atmosphere.sunOcclusion
    }
    let greatestStep = 0
    let before = occlusionAt(0)

    for (let heightMeters = 10; heightMeters < 12_000; heightMeters += 10) {
      const occlusion = occlusionAt(heightMeters)

      greatestStep = Math.max(greatestStep, Math.abs(occlusion - before))
      before = occlusion
    }

    expect(greatestStep).toBeLessThan(0.02)
    expect(occlusionAt(2000)).toBeLessThan(occlusionAt(0) - 0.05)
    // Over them all, the ground below is under both again.
    expect(occlusionAt(6000)).toBeCloseTo(occlusionAt(0), 5)
  })
})

describe('the cover of an upper cloud layer, coming and going', () => {
  it.each([1300, 2500, 3500])('changes the light on a camera between the two at %i m gradually, and its clear sky never turns grey', heightMeters => {
    const atmosphere: FakeAtmosphere = { sunOcclusion: 0, overcastTopMeters: 0, sunDirectionECEF: new Vector3(1, 0, 0) }
    const earth = { requestFrame: () => {}, atmosphere, date: new Date(0) }
    const camera = groundCamera()

    camera.position.set(6_378_137 + heightMeters, 0, 0)
    const upper = new Clouds({ name: 'above', coverage: 0, altitudeMeters: 4000, thicknessMeters: 800, cloudType: 'stratus' })
    const low = new Clouds({ coverage: 0.9, altitudeMeters: 700, thicknessMeters: 2500, cloudType: 'stratus' })
    const layers = [low, upper].map(clouds => install(clouds, atmosphere, { earth, camera }))
    let before = NaN
    let greatestStep = 0
    let greatestGrey = 0

    for (let coverage = 0; coverage < 0.06; coverage += 0.0001) {
      upper.setSettings({ ...upper.settings, coverage })

      for (const layer of layers) layer.update()

      const { sunOcclusion, overcastTopMeters } = atmosphere

      if (!Number.isNaN(before)) greatestStep = Math.max(greatestStep, Math.abs(sunOcclusion - before))

      before = sunOcclusion
      // As `AtmosphereContext.getSeenOcclusion`.
      greatestGrey = Math.max(greatestGrey, sunOcclusion * (1 - MathUtils.smoothstep(heightMeters, overcastTopMeters - 500, overcastTopMeters)))
    }

    expect(greatestStep).toBeLessThan(0.01)
    expect(greatestGrey).toBeLessThan(0.1)
    expect(atmosphere.overcastTopMeters).toBeGreaterThan(4000)
    expect((upper as unknown as { shading: { undrawnInFront: { value: number } } }).shading.undrawnInFront.value).toBe(0)
  })
})

describe('an upper deck behind a low one that does not show', () => {
  const hiddenShareAt = (heightMeters: number, lowDrawn: boolean): number[] => {
    const atmosphere = atmosphereUnder()
    const earth = { requestFrame: () => {}, atmosphere, date: new Date(0) }
    const camera = groundCamera()

    camera.position.set(6_378_137 + heightMeters, 0, 0)
    const low = new Clouds({ coverage: 0.9, altitudeMeters: 700, thicknessMeters: 1000, cloudType: 'cumulus', quality: 'high' })
    const high = new Clouds({ name: 'above', coverage: 0.8, altitudeMeters: 6000, thicknessMeters: 800, cloudType: 'cumulus', quality: 'high' })
    const layers = [low, high].map(clouds => install(clouds, atmosphere, { earth, camera }))

    compile(high)
    if (lowDrawn) {
      compile(low)
      ;(low as unknown as { shading: { volumeRangeKilometers: { value: number } } }).shading.volumeRangeKilometers.value = 50
    }

    for (const layer of layers) layer.update()

    for (const layer of layers) layer.update()

    const shares = [low, high].map(clouds => (clouds as unknown as { shading: { undrawnInFront: { value: number } } }).shading.undrawnInFront.value)

    layers[1]!.dispose()
    expect((high as unknown as { shading: { undrawnInFront: { value: number } } }).shading.undrawnInFront.value).toBe(0)

    return shares
  }

  it('is hidden by its cover from below, and not once drawn or passed', () => {
    const [low, high] = hiddenShareAt(200, false)

    expect(low).toBe(0)
    expect(high).toBeCloseTo(0.9, 2)
    expect(hiddenShareAt(200, true)[1]).toBeCloseTo(0, 5)
    expect(hiddenShareAt(3000, false)[1]).toBeCloseTo(0, 5)
  })
})
