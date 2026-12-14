import { Group, PerspectiveCamera } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { bubbleCloudAlbedo, computeWaterOptics, WATER_BUBBLE_CLOUD_ALBEDO } from '../src/optics.js'
import {
  foamDiffusionWeight,
  foamGatherWeights,
  foamResampledDiffusionWeight,
  foamStepSeconds,
  foamTraceFraction,
  WAVE_BUBBLE_LIFETIME_SECONDS,
  WAVE_FOAM_LIFETIME_SECONDS,
  WAVE_FOAM_SPREAD_SHARE,
  WAVE_FOAM_WIND_DRIFT_SHARE,
  type FoamArithmetic,
} from '../src/waves/foam.js'
import { foamKept } from '../src/waves/WaveComputeField.js'
import { WAVE_CASCADE_LENGTHS_METERS } from '../src/waves/WaveField.js'
import { WAVE_COMPUTE_GRID_SIZE } from '../src/waves/waveSurfaceDefinitions.js'
import { WaveSurface } from '../src/waves/WaveSurface.js'

const numbers: FoamArithmetic<number> = { add: (value, other) => value + other, multiply: (value, other) => value * other }

/** The weights' sum, mean position and variance about it, positions -1 to 2 from the traced texel. */
const moments = (weights: readonly number[]): { sum: number; mean: number; variance: number } => {
  const sum = weights.reduce((total, weight) => total + weight, 0)
  const mean = weights.reduce((total, weight, index) => total + weight * (index - 1), 0) / sum
  const variance = weights.reduce((total, weight, index) => total + weight * (index - 1 - mean) ** 2, 0) / sum

  return { sum, mean, variance }
}

/**
 * The column pass's foam step replayed on a periodic line of `size` texels, as the GPU does it along each axis: traced
 * back by `driftTexels`, gathered by `foamGatherWeights`, kept by `kept`. Nothing breaks.
 */
const stepLine = (foam: Float64Array<ArrayBuffer>, driftTexels: number, weight: number, kept: number): Float64Array<ArrayBuffer> => {
  const size = foam.length
  const next = new Float64Array(size)

  for (let texel = 0; texel < size; texel++) {
    const traced = texel - driftTexels
    const cell = Math.floor(traced)
    const weights = foamGatherWeights(traced - cell, weight, numbers)
    let sum = 0

    weights.forEach((value, step) => {
      sum += value * foam[(((cell - 1 + step) % size) + size) % size]!
    })
    next[texel] = sum * kept
  }

  return next
}

/**
 * Runs the foam of a single texel for `seconds` at `framesPerSecond`, spread by `spreadTexels` over the foam's lifetime
 * as the GPU does (the resampling's spread taken off the blur): its amount, centre and spread (texels).
 */
const carry = (
  framesPerSecond: number,
  seconds: number,
  driftTexelsPerSecond: number,
  spreadTexels: number,
): { amount: number; centre: number; spread: number } => {
  const size = 256
  let foam = new Float64Array(size)

  foam[64] = 1
  const step = 1 / framesPerSecond
  const weight = foamResampledDiffusionWeight(
    foamDiffusionWeight(spreadTexels, WAVE_FOAM_LIFETIME_SECONDS, step),
    foamTraceFraction(driftTexelsPerSecond * step),
  )

  for (let frame = 0; frame < Math.round(seconds * framesPerSecond); frame++) foam = stepLine(foam, driftTexelsPerSecond * step, weight, foamKept(step))

  const amount = foam.reduce((total, value) => total + value, 0)
  const centre = foam.reduce((total, value, index) => total + value * index, 0) / amount
  const spread = Math.sqrt(foam.reduce((total, value, index) => total + value * (index - centre) ** 2, 0) / amount)

  return { amount, centre, spread }
}

describe('foam carried by the drift', () => {
  it('steps by the clock, none on the first frame or backwards, at most a second', () => {
    expect(foamStepSeconds(null)).toBe(0)
    expect(foamStepSeconds(-0.5)).toBe(0)
    expect(foamStepSeconds(Number.NaN)).toBe(0)
    expect(foamStepSeconds(0.016)).toBe(0.016)
    expect(foamStepSeconds(60)).toBe(1)
    // The bubbles fade over their own lifetime, by the same clamped step.
    expect(foamKept(0.5, WAVE_BUBBLE_LIFETIME_SECONDS)).toBeCloseTo(Math.exp(-0.5 / WAVE_BUBBLE_LIFETIME_SECONDS), 9)
    expect(foamKept(60, WAVE_BUBBLE_LIFETIME_SECONDS)).toBeCloseTo(Math.exp(-1 / WAVE_BUBBLE_LIFETIME_SECONDS), 9)
  })

  it('gathers bilinearly with the blur: the foam keeps its amount and moves by exactly the back-trace', () => {
    for (const fraction of [0, 0.1, 0.5, 0.93]) {
      for (const weight of [0, 0.01, 0.25, 0.5]) {
        const weights = foamGatherWeights(fraction, weight, numbers)
        const { sum, mean, variance } = moments(weights)

        expect(sum).toBeCloseTo(1, 12)
        expect(mean).toBeCloseTo(fraction, 12)
        // The interpolation's own spread plus the blur's 2w.
        expect(variance).toBeCloseTo(fraction * (1 - fraction) + 2 * weight, 12)
        for (const value of weights) expect(value).toBeGreaterThanOrEqual(0)
      }
    }
  })
})

describe('foam carried by the drift, spreading', () => {
  it('spreads by its share of the tile over its lifetime, whatever the frame rate, and bounds a long step', () => {
    const spread = WAVE_FOAM_SPREAD_SHARE * WAVE_COMPUTE_GRID_SIZE

    // The variance added per step, summed over the lifetime, is the spread squared.
    for (const step of [1 / 120, 1 / 60, 1 / 20]) {
      const weight = foamDiffusionWeight(spread, WAVE_FOAM_LIFETIME_SECONDS, step)

      expect(2 * weight * (WAVE_FOAM_LIFETIME_SECONDS / step)).toBeCloseTo(spread * spread, 9)
    }

    // A long step (a tab resumed) never makes the centre negative.
    expect(foamDiffusionWeight(spread, WAVE_FOAM_LIFETIME_SECONDS, 1)).toBe(0.5)
    expect(foamDiffusionWeight(spread, WAVE_FOAM_LIFETIME_SECONDS, 0)).toBe(0)
  })

  it("takes the resampling's own spread off the blur, so a step spreads the foam by the target", () => {
    expect(foamTraceFraction(0.25)).toBeCloseTo(0.75, 12)
    expect(foamTraceFraction(-1.4)).toBeCloseTo(0.4, 12)
    expect(foamTraceFraction(3)).toBe(0)
    for (const fraction of [0, 0.22, 0.39, 0.5, 0.61, 0.95]) {
      for (const target of [0.01, 0.13, 0.3, 0.5]) {
        const weight = foamResampledDiffusionWeight(target, fraction)
        const { variance } = moments(foamGatherWeights(fraction, weight, numbers))

        if (target >= (fraction * (1 - fraction)) / 2) {
          expect(variance).toBeCloseTo(2 * target, 12)
        } else {
          // The resampling alone spreads it more than the target: no blur on top.
          expect(weight).toBe(0)
          expect(variance).toBeCloseTo(fraction * (1 - fraction), 12)
        }
      }
    }
  })
})

describe('foam carried by the drift, frame rates', () => {
  it('spreads a drifting foam by the same amount over a second at 30, 60 and 120 frames a second', () => {
    // 0.61 texels a step at 60 frames a second (the 2.1 m cascade in a 10 m/s wind), and a target large enough to hold
    // the resampling's spread at every rate: 28 texels² a second.
    const driftTexelsPerSecond = 0.61 * 60
    const spread = Math.sqrt(28 * WAVE_FOAM_LIFETIME_SECONDS)

    for (const framesPerSecond of [30, 60, 120]) {
      const result = carry(framesPerSecond, 1, driftTexelsPerSecond, spread)

      expect(result.spread ** 2).toBeCloseTo(28, 6)
      expect(result.centre - 64).toBeCloseTo(driftTexelsPerSecond, 6)
    }
  })

  it('drifts the foam downwind at the drift speed, fading and spreading alike at 30 and 120 frames a second', () => {
    // The largest cascade at 256 texels in a 20 m/s wind: 0.6 m/s, about a fifth of a texel a second.
    const driftTexels = (20 * WAVE_FOAM_WIND_DRIFT_SHARE * WAVE_COMPUTE_GRID_SIZE) / WAVE_CASCADE_LENGTHS_METERS[0]
    const spread = WAVE_FOAM_SPREAD_SHARE * WAVE_COMPUTE_GRID_SIZE
    const slow = carry(30, WAVE_FOAM_LIFETIME_SECONDS, driftTexels, spread)
    const fast = carry(120, WAVE_FOAM_LIFETIME_SECONDS, driftTexels, spread)

    for (const result of [slow, fast]) {
      expect(result.amount).toBeCloseTo(Math.exp(-1), 6)
      expect(result.centre - 64).toBeCloseTo(driftTexels * WAVE_FOAM_LIFETIME_SECONDS, 6)
      // Slow drift: the resampling spreads it by less than the target each step, and the blur adds the rest.
      expect(result.spread ** 2).toBeCloseTo(spread ** 2, 6)
    }

    // The smallest cascade's foam moves many texels a frame: still where the drift takes it.
    const fineDriftTexels = (8 * WAVE_FOAM_WIND_DRIFT_SHARE * WAVE_COMPUTE_GRID_SIZE) / WAVE_CASCADE_LENGTHS_METERS[3]
    const fine = carry(60, 1, fineDriftTexels, spread)

    expect(fine.centre - 64).toBeCloseTo(fineDriftTexels, 6)
  })
})

describe('foam carried by the drift, the GPU', () => {
  it('hands the wind drift to the GPU simulation and swaps the foam buffers each step', () => {
    const surface = new WaveSurface()

    surface.setSeaState({ windSpeedMetersPerSecond: 20, windDirectionDegrees: 270, fetchKilometers: 300, temperatureCelsius: 15, salinityPartsPerThousand: 35 })
    // From the west: east, at 3 % of the wind.
    surface.setWind(20, 270)
    const earth = new Group()

    earth.updateMatrixWorld()
    const camera = new PerspectiveCamera()

    camera.position.set(6378137 + 300, 0, 0)
    camera.updateMatrixWorld()
    const webgpu = { backend: { isWebGPUBackend: true }, compute: () => {} } as unknown as WebGPURenderer

    surface.update(0.016, camera, earth, webgpu)
    const compute = surface.compute!

    expect(compute.foamDriftMetersPerSecond.x).toBeCloseTo(20 * WAVE_FOAM_WIND_DRIFT_SHARE, 9)
    expect(compute.foamDriftMetersPerSecond.y).toBeCloseTo(0, 9)
    // A wind change reaches the running simulation.
    surface.setWind(10, 0)
    expect(compute.foamDriftMetersPerSecond.y).toBeCloseTo(-10 * WAVE_FOAM_WIND_DRIFT_SHARE, 9)
    const internals = compute as unknown as { foamReadOffset: { value: number }; foamBackTraceMeters: { value: { y: number } }; cellCount: number }

    // The first step wrote the second half; the next reads it, and writes the first.
    expect(internals.foamReadOffset.value).toBe(internals.cellCount)
    surface.update(0.016, camera, earth, webgpu)
    expect(internals.foamReadOffset.value).toBe(0)
    expect(internals.foamBackTraceMeters.value.y).toBeCloseTo(-10 * WAVE_FOAM_WIND_DRIFT_SHARE * 0.016, 9)
    surface.dispose()
  })
})

describe('bubble cloud', () => {
  it('glows turquoise-white under the surface: red dimmed most, never brighter than the bubbles', () => {
    const optics = computeWaterOptics({ chlorophyllMilligramsPerCubicMeter: 0.1, salinityPartsPerThousand: 35 })
    const [red, green, blue] = bubbleCloudAlbedo(optics.diffuseAttenuationPerMeter)

    expect(red).toBeLessThan(green)
    expect(red).toBeLessThan(blue)
    for (const band of [red, green, blue]) expect(band).toBeLessThanOrEqual(WATER_BUBBLE_CLOUD_ALBEDO)

    // Far brighter than the deep water it lies in.
    expect(green).toBeGreaterThan(optics.deepAlbedo[1] * 5)
    // Deeper, dimmer.
    expect(bubbleCloudAlbedo(optics.diffuseAttenuationPerMeter, 2)[0]).toBeLessThan(red)
  })
})
