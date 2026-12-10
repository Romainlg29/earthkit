import { describe, expect, it } from 'vitest'

import type { Vector4 } from 'three'

import {
  breakingFactor,
  cascadeDepthWeight,
  depthFrequency,
  depthShapedHeightRatio,
  kitaigorodskiiDepthFunction,
  swellDepthFactor,
  WAVE_BREAKING_DEPTH_RATIO,
  WAVE_UNKNOWN_DEPTH_METERS,
  windSeaDepthFactor,
} from '../src/waves/depth.js'
import { WaveField } from '../src/waves/WaveField.js'
import { WaveSurface } from '../src/waves/WaveSurface.js'
import { deepWavenumber, shoalingCoefficient } from '../src/waves/surf.js'
import type { SeaStateOptions } from '../src/waves/spectrum.js'

const GRAVITY = 9.81

/** kh solving the dispersion relation exactly (Newton's method) for `ω_h² = kh tanh(kh)`. */
const exactDepthWavenumber = (depthFrequencySquared: number): number => {
  let kh = Math.max(Math.sqrt(depthFrequencySquared), depthFrequencySquared)

  for (let step = 0; step < 60; step++) {
    const tanhValue = Math.tanh(kh)

    kh -= (kh * tanhValue - depthFrequencySquared) / (tanhValue + kh * (1 - tanhValue * tanhValue))
  }

  return kh
}

/** Kitaigorodskii's φ exactly: `tanh²(kh) / (1 + 2kh / sinh(2kh))`. */
const exactKitaigorodskii = (depthFrequency: number): number => {
  const kh = exactDepthWavenumber(depthFrequency * depthFrequency)

  return Math.tanh(kh) ** 2 / (1 + (2 * kh) / Math.sinh(2 * kh))
}

const swellySea: SeaStateOptions = {
  windSpeedMetersPerSecond: 6,
  windDirectionDegrees: 90,
  fetchKilometers: 100,
  temperatureCelsius: 18,
  salinityPartsPerThousand: 35,
  swell: { heightMeters: 2.5, periodSeconds: 14, directionDegrees: 90 },
}

describe('depth-shaped waves', () => {
  it("gives Kitaigorodskii's depth function: ω_h²/2 in the shallows, exactly 1 in deep water, rising smoothly between", () => {
    for (const frequency of [0, 0.1, 0.5, 0.9, 1]) expect(kitaigorodskiiDepthFunction(frequency)).toBeCloseTo((frequency * frequency) / 2, 12)

    for (const frequency of [2, 2.5, 10, 1e4]) expect(kitaigorodskiiDepthFunction(frequency)).toBe(1)

    let previous = 0

    for (let frequency = 0.01; frequency <= 3; frequency += 0.01) {
      const value = kitaigorodskiiDepthFunction(frequency)

      expect(value).toBeGreaterThanOrEqual(previous)
      expect(Math.abs(value - previous)).toBeLessThan(0.021)
      previous = value
    }

    // Thompson & Vincent's form stays within 0.03 of the exact `tanh²(kh) / (1 + 2kh / sinh 2kh)`.
    for (let frequency = 0.05; frequency <= 3; frequency += 0.05) {
      expect(Math.abs(kitaigorodskiiDepthFunction(frequency) - exactKitaigorodskii(frequency))).toBeLessThan(0.03)
    }
  })

  it('takes ω_h = √(k₀ h) for a gravity wave, as ω √(h / g)', () => {
    const period = 10
    const frequency = (2 * Math.PI) / period

    expect(depthFrequency(deepWavenumber(period), 12)).toBeCloseTo(frequency * Math.sqrt(12 / GRAVITY), 12)
  })
})

describe('depth-shaped waves, shallows', () => {
  it('lets a wave feel the bottom only where the water is shallower than about half its wavelength', () => {
    const swell = deepWavenumber(14)
    const chop = deepWavenumber(2)

    // In 10 m of water a 14 s swell (300 m long) feels the bottom; a 2 s chop (6 m long) does not.
    expect(windSeaDepthFactor(swell, 10)).toBeLessThan(0.2)
    expect(windSeaDepthFactor(chop, 10)).toBe(1)
    expect(windSeaDepthFactor(swell, WAVE_UNKNOWN_DEPTH_METERS)).toBe(1)
  })

  it("shoals a swell by Green's law, the square of the linear shoaling coefficient: 1 in deep water, more in the shallows", () => {
    const swell = deepWavenumber(14)

    expect(swellDepthFactor(swell, WAVE_UNKNOWN_DEPTH_METERS)).toBe(1)
    expect(swellDepthFactor(deepWavenumber(20), 1000)).toBe(1)
    expect(swellDepthFactor(swell, 3)).toBeGreaterThan(1.5)
    // Its least, about 0.84, where kh ≈ 1.3.
    expect(shoalingCoefficient(1.3) ** 2).toBeCloseTo(0.84, 2)
  })
})

describe('depth-shaped waves, cascades', () => {
  it('weighs each cascade at the depth by its wind sea and its swell, exactly 1 in deep water', () => {
    const windy = { windMeanWavenumber: deepWavenumber(12), swellMeanWavenumber: deepWavenumber(12), swellShare: 0 }
    const swelly = { ...windy, swellShare: 1 }
    const mixed = { ...windy, swellShare: 0.5 }

    for (const cascade of [windy, swelly, mixed]) expect(cascadeDepthWeight(cascade, WAVE_UNKNOWN_DEPTH_METERS)).toBe(1)

    // A saturated wind sea loses energy over the shallows; a swell keeps its flux and grows.
    expect(cascadeDepthWeight(windy, 5)).toBeLessThan(0.4)
    expect(cascadeDepthWeight(swelly, 5)).toBeGreaterThan(1)
    expect(cascadeDepthWeight(mixed, 5) ** 2).toBeCloseTo((cascadeDepthWeight(windy, 5) ** 2 + cascadeDepthWeight(swelly, 5) ** 2) / 2, 12)
  })

  it('takes each cascade at its energy-weighted mean wavenumbers, inside its band', () => {
    const field = new WaveField({ gridSize: 64 })

    field.setSeaState(swellySea)
    const total = field.cascades.reduce((sum, cascade) => sum + cascade.heightVariance, 0)

    expect(total).toBeGreaterThan(0)
    for (const cascade of field.cascades) {
      for (const wavenumber of [cascade.windMeanWavenumber, cascade.swellMeanWavenumber]) {
        expect(wavenumber).toBeGreaterThanOrEqual(cascade.minimumWavenumber)
        expect(wavenumber).toBeLessThan(cascade.maximumWavenumber)
      }

      expect(cascade.swellShare).toBeGreaterThanOrEqual(0)
      expect(cascade.swellShare).toBeLessThanOrEqual(1)
    }

    // The 14 s swell lies in the longest cascade, about its peak's wavenumber, and carries most of its height.
    const longest = field.cascades[0]!

    expect(longest.swellMeanWavenumber / deepWavenumber(14)).toBeGreaterThan(0.8)
    expect(longest.swellMeanWavenumber / deepWavenumber(14)).toBeLessThan(1.4)
    expect(longest.swellShare).toBeGreaterThan(0.5)
    // The shortest cascade holds little of the swell (its spectrum's tail) and only short waves.
    expect(field.cascades[3]!.swellShare).toBeLessThan(0.1)
    expect(field.cascades[3]!.windMeanWavenumber).toBeGreaterThan(field.cascades[2]!.windMeanWavenumber)
  })
})

describe('depth-shaped waves, bands and shaders', () => {
  it('keeps the middle of each band where a cascade holds no waves (still air)', () => {
    const field = new WaveField({ gridSize: 32 })

    field.setSeaState({ ...swellySea, windSpeedMetersPerSecond: 0, swell: null })
    for (const cascade of field.cascades) {
      expect(cascade.heightVariance).toBe(0)
      expect(cascade.swellShare).toBe(0)
      expect(cascade.windMeanWavenumber).toBeGreaterThan(cascade.minimumWavenumber)
      expect(cascade.windMeanWavenumber).toBeLessThan(cascade.maximumWavenumber)
    }
  })

  it("hands the shaders each cascade's wavenumbers, swell share and share of the height, the shares summing to 1", () => {
    const surface = new WaveSurface()

    surface.setSeaState(swellySea)
    const spectra = (surface as unknown as { cascadeDepthSpectra: { value: Vector4 }[] }).cascadeDepthSpectra
    const field = surface.field

    expect(spectra.reduce((sum, spectrum) => sum + spectrum.value.w, 0)).toBeCloseTo(1, 9)
    spectra.forEach((spectrum, index) => {
      expect(spectrum.value.x).toBe(field.cascades[index]!.windMeanWavenumber)
      expect(spectrum.value.y).toBe(field.cascades[index]!.swellMeanWavenumber)
      expect(spectrum.value.z).toBe(field.cascades[index]!.swellShare)
    })
    surface.dispose()
  })
})

describe('depth-shaped waves, breaking', () => {
  it('breaks on the height the depth left, so the two never damp the waves twice', () => {
    const field = new WaveField({ gridSize: 64 })

    field.setSeaState(swellySea)
    const total = field.cascades.reduce((sum, cascade) => sum + cascade.heightVariance, 0)
    const shares = field.cascades.map(cascade => cascade.heightVariance / total)
    const height = 4 * Math.sqrt(total)
    // Deep water: every weight 1, the whole height, no breaking.
    const deep = field.cascades.map(cascade => cascadeDepthWeight(cascade, WAVE_UNKNOWN_DEPTH_METERS))

    expect(deep.every(weight => weight === 1)).toBe(true)
    expect(depthShapedHeightRatio(deep, shares)).toBeCloseTo(1, 12)
    expect(breakingFactor(WAVE_UNKNOWN_DEPTH_METERS, height, depthShapedHeightRatio(deep, shares))).toBe(1)
    for (const depth of [1, 2, 4, 8, 16, 40]) {
      const weights = field.cascades.map(cascade => cascadeDepthWeight(cascade, depth))
      const ratio = depthShapedHeightRatio(weights, shares)
      const calm = breakingFactor(depth, height, ratio)

      // What is left never stands taller than the breaking limit, and is cut only as far as it reaches it.
      expect(height * ratio * calm).toBeLessThanOrEqual(depth * WAVE_BREAKING_DEPTH_RATIO + 1e-9)
      if (height * ratio <= depth * WAVE_BREAKING_DEPTH_RATIO) expect(calm).toBe(1)
      else expect(height * ratio * calm).toBeCloseTo(depth * WAVE_BREAKING_DEPTH_RATIO, 9)

      // The short chop runs on as in deep water while the swell's cascade changes.
      expect(weights[3]).toBe(1)
      expect(weights[0]).not.toBe(1)
    }
  })
})
