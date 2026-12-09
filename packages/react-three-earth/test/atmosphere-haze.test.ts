import { Vector2 } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import { AtmosphereParameters } from '../src/atmosphere/AtmosphereParameters.js'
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

describe('Atmosphere.setParameters (a new haze, live)', () => {
  it('keeps its own copy of the parameters, so the app\'s object never changes', () => {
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
    const other = AtmosphereParameters.create({ bottomRadiusMeters: 3_390_000, textureSizesTexels: { ...new AtmosphereParameters().textureSizesTexels, transmittance: new Vector2(128, 32) } })
    expect(atmosphere.canSetParameters(other)).toBe(false)
    expect(() => atmosphere.setParameters(other)).toThrow(/bottomRadiusMeters, textureSizesTexels.*new Atmosphere/)
    expect(atmosphere.parameters.bottomRadiusMeters).toBe(6_360_000)
    expect(atmosphere.loads).toBe(1)
  })

  it('refreshes the stand-in sky\'s tables for the new haze', () => {
    const atmosphere = new Atmosphere({ cache: false })
    const standInSky = atmosphere.context.standInSky!
    const updateHaze = vi.spyOn(standInSky, 'updateHaze')
    atmosphere.setParameters(AtmosphereParameters.fromVisibility(5000))
    expect(updateHaze).toHaveBeenCalledOnce()
  })
})
