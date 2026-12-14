import { vec4 } from 'three/tsl'
import { describe, expect, it } from 'vitest'

import { AtmosphereModel } from '../src/atmosphere/AtmosphereModel.js'
import { AtmosphereParameters } from '../src/atmosphere/AtmosphereParameters.js'

class ProbeModel extends AtmosphereModel {
  mieScattering(): unknown {
    return this.extrapolatedSingleMieScattering(vec4(1, 1, 1, 1))
  }
}

/** Every number held by a node graph, so a non-finite constant (which three writes into the shader as `NaN.0`) shows up. */
const numbersIn = (value: unknown, seen = new Set<unknown>(), found: number[] = []): number[] => {
  if (typeof value === 'number') found.push(value)
  else if (value !== null && typeof value === 'object' && !seen.has(value)) {
    seen.add(value)
    for (const key of Object.keys(value)) if (key !== 'parent') numbersIn((value as Record<string, unknown>)[key], seen, found)
  }

  return found
}

describe('atmosphere without haze', () => {
  it('has zero Mie scattering past the haze visibility limit', () => {
    expect(AtmosphereParameters.fromVisibility(300_000).mieScatteringPerMeter.x).toBe(0)
  })

  it('builds the Mie extrapolation without a non-finite constant', () => {
    const model = new ProbeModel(AtmosphereParameters.fromVisibility(300_000))

    expect(numbersIn(model.mieScattering()).every(value => Number.isFinite(value))).toBe(true)
  })

  it('still builds a finite ratio with haze', () => {
    const model = new ProbeModel(AtmosphereParameters.fromVisibility(20_000))

    expect(numbersIn(model.mieScattering()).every(value => Number.isFinite(value))).toBe(true)
  })
})
