import type { RenderPassInputs } from '@earthkit/globe/plugin'
import { PerspectiveCamera } from 'three'
import { float, vec4 } from 'three/tsl'
import { describe, expect, it } from 'vitest'

import { Clouds } from '../src/index.js'

/** The parts of the clouds' pass the test builds and follows. */
interface BuiltClouds {
  adaptive: { scaleIndex: number }
  pass: {
    followShowers(state: { showerVisibilityMeters: number }): boolean
    followResolutionScale(): void
    build(inputs: RenderPassInputs): unknown
    lowResolution: Array<{ getResolutionScale(): number }>
  }
}

describe('CloudPass.followResolutionScale', () => {
  it('draws the rain shafts at the resolution of the clouds they hang from', () => {
    const { adaptive, pass } = new Clouds({ quality: 'ultra' }) as unknown as BuiltClouds
    const inputs = { color: vec4(0), depth: float(1), camera: new PerspectiveCamera(), atmosphere: null, disposeOnRebuild: () => {}, requestFrame: () => {} }

    pass.followShowers({ showerVisibilityMeters: 2000 })
    pass.build(inputs as unknown as RenderPassInputs)
    const scales = () => pass.lowResolution.map(target => target.getResolutionScale())

    expect(scales()).toEqual([0.5, 0.5])
    adaptive.scaleIndex = 2
    pass.followResolutionScale()
    expect(scales()).toEqual([0.25, 0.25])
  })
})

describe('Clouds.createTransmittanceAlongRay', () => {
  it('refuses a number of steps the shader cannot loop over', () => {
    const clouds = new Clouds()

    expect(() => clouds.createTransmittanceAlongRay(new PerspectiveCamera(), { steps: 0 })).toThrow(/whole number from 1 to 64/)
    expect(() => clouds.createTransmittanceAlongRay(new PerspectiveCamera(), { steps: 2.5 })).toThrow(/whole number from 1 to 64/)
    expect(clouds.createTransmittanceAlongRay(new PerspectiveCamera())(float(10))).toBeDefined()
  })
})
