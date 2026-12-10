import { Vector2 } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import { AtmosphereParameters } from '../src/atmosphere/AtmosphereParameters.js'
import { AtmosphereTextures } from '../src/atmosphere/AtmosphereTextures.js'
import { Atmosphere } from '../src/core/Atmosphere.js'

/** An atmosphere that records its loads instead of running them. */
class RecordingAtmosphere extends Atmosphere {
  loads = 0

  protected override generate(): Promise<boolean> {
    this.loads++
    this.generationRunning = true

    return new Promise(() => {})
  }
}

const renderer = { reversedDepthBuffer: true } as unknown as WebGPURenderer

describe('Atmosphere.setParameters (a new haze, live) (1 of 3)', () => {
  it("keeps its own copy of the parameters, so the app's object never changes", () => {
    const given = AtmosphereParameters.fromVisibility(40_000)
    const atmosphere = new Atmosphere({ parameters: given, cache: false })

    expect(atmosphere.parameters).not.toBe(given)
    expect(atmosphere.parameters).toBeInstanceOf(AtmosphereParameters)
    expect(atmosphere.parameters.mieExtinctionPerMeter.equals(given.mieExtinctionPerMeter)).toBe(true)
    const before = given.mieExtinctionPerMeter.clone()

    atmosphere.setParameters(AtmosphereParameters.fromVisibility(10_000))
    expect(given.mieExtinctionPerMeter.equals(before)).toBe(true)
    // Back to the first haze: it applies, since the copy changed and the app's object did not.
    atmosphere.setParameters(given)
    expect(atmosphere.parameters.mieExtinctionPerMeter.equals(before)).toBe(true)
  })

  it('takes another visibility or kind of aerosol into its uniforms and loads the textures again in place', () => {
    const atmosphere = new RecordingAtmosphere({ parameters: AtmosphereParameters.fromAerosol('continentalAverage'), cache: false })

    atmosphere.install(renderer)
    expect(atmosphere.loads).toBe(1)
    const context = atmosphere.context
    const hazy = AtmosphereParameters.fromAerosol('urban', 8000)

    expect(atmosphere.canSetParameters(hazy)).toBe(true)
    atmosphere.setParameters(hazy)
    expect(atmosphere.context).toBe(context)
    expect(atmosphere.loads).toBe(2)
    expect(atmosphere.generating).toBe(true)
    const model = context.model

    expect(model.mieExtinctionPerKilometer.value.y).toBeCloseTo(hazy.mieExtinctionPerMeter.y * 1000, 12)
    expect(model.mieScatteringPerKilometer.value.x).toBeCloseTo(hazy.mieScatteringPerMeter.x * 1000, 12)
    expect(model.mieScaleHeightKilometers.value).toBe(hazy.mieScaleHeightMeters / 1000)
    // The same haze again changes nothing and loads nothing.
    atmosphere.setParameters(AtmosphereParameters.fromAerosol('urban', 8000))
    expect(atmosphere.loads).toBe(2)
  })

  it('refuses fields compiled into the shaders, naming them, and changes nothing', () => {
    const atmosphere = new RecordingAtmosphere({ cache: false })

    atmosphere.install(renderer)
    const other = AtmosphereParameters.create({
      bottomRadiusMeters: 3_390_000,
      textureSizesTexels: { ...new AtmosphereParameters().textureSizesTexels, transmittance: new Vector2(128, 32) },
    })

    expect(atmosphere.canSetParameters(other)).toBe(false)
    expect(() => atmosphere.setParameters(other)).toThrow(/bottomRadiusMeters, textureSizesTexels.*new Atmosphere/)
    expect(atmosphere.parameters.bottomRadiusMeters).toBe(6_360_000)
    expect(atmosphere.loads).toBe(1)
  })
})

describe('Atmosphere.setParameters (a new haze, live) (2 of 3)', () => {
  it("refreshes the stand-in sky's tables for the new haze", () => {
    const atmosphere = new Atmosphere({ cache: false })
    const standInSky = atmosphere.context.standInSky!
    const updateHaze = vi.spyOn(standInSky, 'updateHaze')

    atmosphere.setParameters(AtmosphereParameters.fromVisibility(5000))
    expect(updateHaze).toHaveBeenCalledOnce()
  })
})

describe('Atmosphere.setParameters (a new haze, live) (3 of 3)', () => {
  it('keeps the sky on screen while the new haze loads aside, then swaps textures and uniforms together', async () => {
    // The real load path, with the GPU work stubbed: each set's `generate` waits for the test.
    const finishes = new Map<AtmosphereTextures, (milliseconds: number) => void>()
    const generate = vi.spyOn(AtmosphereTextures.prototype, 'generate').mockImplementation(function (this: AtmosphereTextures) {
      return new Promise<number | null>(resolve => {
        finishes.set(this, resolve)
      })
    })
    const copyFrom = vi.spyOn(AtmosphereTextures.prototype, 'copyFrom').mockImplementation(() => {})
    const gpu = { reversedDepthBuffer: true, init: () => Promise.resolve(), hasFeature: () => true } as unknown as WebGPURenderer
    const atmosphere = new Atmosphere({ parameters: AtmosphereParameters.fromVisibility(60_000), cache: false })

    vi.spyOn(atmosphere.illuminance, 'readBack').mockResolvedValue()
    atmosphere.install(gpu)
    const settle = () =>
      new Promise(resolve => {
        setTimeout(resolve, 0)
      })

    await settle()
    const live = atmosphere.context.textures

    finishes.get(live)!(10)
    expect(await atmosphere.ready).toBe(true)
    const clearExtinction = atmosphere.context.model.mieExtinctionPerKilometer.value.y
    const restart = vi.spyOn(atmosphere.context.standInSky!, 'restart')

    atmosphere.setParameters(AtmosphereParameters.fromVisibility(8000))
    await settle()
    // The sky on screen stays: textures ready, old haze in the uniforms, no stand-in, while a second set loads.
    expect(atmosphere.context.texturesReady.value).toBe(1)
    expect(restart).not.toHaveBeenCalled()
    expect(atmosphere.context.model.mieExtinctionPerKilometer.value.y).toBe(clearExtinction)
    expect(atmosphere.generating).toBe(true)
    const aside = [...finishes.keys()].find(textures => textures !== live)!

    expect(aside).toBeDefined()
    expect(copyFrom).not.toHaveBeenCalled()

    finishes.get(aside)!(10)
    expect(await atmosphere.ready).toBe(true)
    expect(copyFrom).toHaveBeenCalledWith(gpu, aside)
    expect(atmosphere.context.model.mieExtinctionPerKilometer.value.y).toBeGreaterThan(clearExtinction * 5)
    expect(atmosphere.parameters.mieExtinctionPerMeter.y).toBeCloseTo(AtmosphereParameters.fromVisibility(8000).mieExtinctionPerMeter.y, 12)
    expect(atmosphere.generating).toBe(false)
    // A load that fails leaves the haze waiting: the same haze again tries again.
    finishes.clear()
    atmosphere.setParameters(AtmosphereParameters.fromVisibility(3000))
    await settle()
    const failing = [...finishes.keys()].find(textures => textures !== live)!

    generate.mockImplementationOnce(() => Promise.reject(new Error('lost device')))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    finishes.clear()
    atmosphere.setParameters(AtmosphereParameters.fromVisibility(2000))
    await settle()
    expect(await atmosphere.ready).toBe(false)
    expect(failing).toBeDefined()
    atmosphere.setParameters(AtmosphereParameters.fromVisibility(2000))
    await settle()
    expect(finishes.size).toBe(1)
    error.mockRestore()
    generate.mockRestore()
    copyFrom.mockRestore()
  })
})
