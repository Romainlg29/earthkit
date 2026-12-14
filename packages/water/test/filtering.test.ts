import { DataUtils, Group, PerspectiveCamera } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { cascadeMipLevel, filteredSlopeVariance, waveMipLevelCount, waveMipLevelSize } from '../src/waves/slopeFiltering.js'
import type { SeaStateOptions } from '../src/waves/spectrum.js'
import { WaveField } from '../src/waves/WaveField.js'
import { WAVE_MAXIMUM_CAMERA_HEIGHT_METERS } from '../src/waves/waveSurfaceDefinitions.js'
import { WaveSurface } from '../src/waves/WaveSurface.js'

const openOcean: SeaStateOptions = {
  windSpeedMetersPerSecond: 10,
  windDirectionDegrees: 270,
  fetchKilometers: 300,
  temperatureCelsius: 15,
  salinityPartsPerThousand: 35,
}

/** One level down, as `WaveComputeField`'s mip kernels build it: each texel the mean of the 2 × 2 above it. */
const downsample = (level: Float64Array, size: number, channels: number): Float64Array => {
  const half = size / 2
  const next = new Float64Array(half * half * channels)

  for (let row = 0; row < half; row++) {
    for (let column = 0; column < half; column++) {
      for (let channel = 0; channel < channels; channel++) {
        let sum = 0

        for (const [dy, dx] of [
          [0, 0],
          [0, 1],
          [1, 0],
          [1, 1],
        ] as const) {
          sum += level[((row * 2 + dy) * size + column * 2 + dx) * channels + channel]!
        }

        next[(row * half + column) * channels + channel] = sum / 4
      }
    }
  }

  return next
}

describe('slope filtering', () => {
  it('sizes the mip chain down to one texel', () => {
    expect(waveMipLevelCount(256)).toBe(9)
    expect(waveMipLevelCount(64)).toBe(7)
    expect([0, 1, 7, 8, 9].map(level => waveMipLevelSize(256, level))).toEqual([256, 128, 2, 1, 1])
  })

  it('reads the level of the texels a pixel covers, never below the first', () => {
    expect(cascadeMipLevel(1, 1)).toBe(0)
    expect(cascadeMipLevel(0.25, 1)).toBe(0)
    expect(cascadeMipLevel(8, 1)).toBeCloseTo(3)
    expect(cascadeMipLevel(6.25, 800 / 256)).toBeCloseTo(1)
  })

  it('takes the variance the mean leaves out, from the first level on', () => {
    expect(filteredSlopeVariance(0.02, 0.1, 0.05, 2)).toBeCloseTo(0.02 - 0.0125)
    // Rounding may make the mean square smaller than the mean's square: never negative.
    expect(filteredSlopeVariance(0.01, 0.1, 0.01, 3)).toBe(0)
    expect(filteredSlopeVariance(0.02, 0, 0, 0)).toBe(0)
    expect(filteredSlopeVariance(0.02, 0, 0, 0.5)).toBeCloseTo(0.01)
  })
})

describe('slope filtering, variance up the chain', () => {
  it('conserves each cascade’s slope variance up the chain: at the top, all of it is variance', () => {
    const field = new WaveField({ seed: 5 })

    field.setSeaState(openOcean)
    field.update(3.5)
    const size = field.gridSize

    for (const cascade of field.cascades) {
      // Level 0 as the column pass writes it: the slopes, and their square in the foam texture's w.
      let level: Float64Array = new Float64Array(size * size * 3)
      let total = 0

      for (let cell = 0; cell < size * size; cell++) {
        const east = DataUtils.fromHalfFloat(cascade.slopes[cell * 2]!)
        const north = DataUtils.fromHalfFloat(cascade.slopes[cell * 2 + 1]!)

        level.set([east, north, east * east + north * north], cell * 3)
        total += east * east + north * north
      }

      total /= size * size
      for (let at = size, index = 1; at > 1; at /= 2, index++) {
        level = downsample(level, at, 3)
        const texels = (at / 2) ** 2
        let variance = 0
        let resolved = 0

        for (let texel = 0; texel < texels; texel++) {
          variance += filteredSlopeVariance(level[texel * 3 + 2]!, level[texel * 3]!, level[texel * 3 + 1]!, index)
          resolved += level[texel * 3]! ** 2 + level[texel * 3 + 1]! ** 2
        }

        // What the pixels' normals still draw and what the roughness takes over add up to the whole, at every level.
        expect((variance + resolved) / texels).toBeCloseTo(total, 6)
        if (at === 2) {
          // The tile's mean slope is 0 (no constant term): the top texel's variance is the cascade's realised variance,
          // within a few percent of the spectrum's expected one, which the shading subtracts it from.
          expect(resolved).toBeLessThan(total * 1e-6)
          expect(variance / cascade.meanSquareSlope).toBeGreaterThan(0.8)
          expect(variance / cascade.meanSquareSlope).toBeLessThan(1.2)
        }
      }
    }
  })

  it('fades the far, filtered waves out before the simulation stops high above', () => {
    const surface = new WaveSurface()
    const earth = new Group()

    earth.updateMatrixWorld()
    const camera = new PerspectiveCamera()
    const webgl = { backend: { isWebGLBackend: true } } as unknown as WebGPURenderer
    const farWeight = (surface as unknown as { farWeight: { value: number } }).farWeight
    const weightAt = (heightMeters: number): number => {
      camera.position.set(6378137 + heightMeters, 0, 0)
      camera.updateMatrixWorld()
      surface.update(0.016, camera, earth, webgl)

      return farWeight.value
    }

    expect(weightAt(300)).toBe(1)
    expect(weightAt(WAVE_MAXIMUM_CAMERA_HEIGHT_METERS * 0.75)).toBeCloseTo(0.5)
    expect(weightAt(WAVE_MAXIMUM_CAMERA_HEIGHT_METERS * 0.95)).toBe(0)
    // Gone with the waves too.
    surface.weight.value = 0
    expect(weightAt(300)).toBe(0)
    surface.dispose()
  })
})
