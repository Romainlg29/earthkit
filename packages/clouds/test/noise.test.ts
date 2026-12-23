import { describe, expect, it } from 'vitest'

import { CLOUD_QUALITY_LEVELS, Clouds } from '../src/index.js'
import { cloudNoiseSlices, detailNoise, periodicPerlin, periodicWorley, shapeNoise, stretchVoxels } from '../src/noise.js'

describe('volumetric noise', () => {
  it('repeats seamlessly across the unit cube', () => {
    for (const [x, y, z] of [
      [0.13, 0.57, 0.91],
      [0.5, 0.02, 0.33],
    ] as const) {
      expect(periodicPerlin(x + 1, y, z - 1, 8)).toBeCloseTo(periodicPerlin(x, y, z, 8), 9)
      expect(periodicWorley(x, y + 1, z, 4)).toBeCloseTo(periodicWorley(x, y, z, 4), 9)
      expect(shapeNoise(x, y, z + 1)).toBeCloseTo(shapeNoise(x, y, z), 9)
      expect(detailNoise(x - 1, y, z)).toBeCloseTo(detailNoise(x, y, z), 9)
    }
  })

  it('fills texels spread over the whole byte range once stretched', () => {
    const size = 16
    const voxels = new Uint8Array(size ** 3)
    const slices = cloudNoiseSlices(voxels, size, detailNoise)

    expect(slices).toHaveLength(size)
    for (const slice of slices) slice()

    stretchVoxels(voxels)
    const sorted = [...voxels].sort((left, right) => left - right)

    expect(sorted[Math.floor(voxels.length * 0.02)]).toBeLessThan(20)
    expect(sorted[Math.floor(voxels.length * 0.98)]).toBeGreaterThan(235)
    const mean = voxels.reduce((sum, value) => sum + value, 0) / voxels.length / 255

    expect(mean).toBeGreaterThan(0.3)
    expect(mean).toBeLessThan(0.7)
  })
})

describe('ultra quality', () => {
  it('is opt-in: volumetric steps only at ultra, never picked by auto', () => {
    expect(CLOUD_QUALITY_LEVELS.ultra.volumetricSteps).toBeGreaterThan(0)
    expect(CLOUD_QUALITY_LEVELS.high.volumetricSteps).toBe(0)
    expect(CLOUD_QUALITY_LEVELS.low.volumetricSteps).toBe(0)
    expect(new Clouds({ quality: 'ultra' }).quality).toBe('ultra')
    expect(new Clouds().quality).not.toBe('ultra')
  })
})

describe('cloud noise generation', () => {
  it('fills the textures on the main thread, row by row, as the worker fills them', async () => {
    const { generateCloudNoise, fillCloudNoise, CLOUD_SHAPE_NOISE_SIZE, CLOUD_DETAIL_NOISE_SIZE } = await import('../src/noise.js')
    const textures = await generateCloudNoise(6, null)
    const shape = new Uint8Array(CLOUD_SHAPE_NOISE_SIZE ** 3)
    const detail = new Uint8Array(CLOUD_DETAIL_NOISE_SIZE ** 3)

    fillCloudNoise(shape, detail)
    // Compared in a loop: `toEqual` takes seconds on arrays of this size
    expect(textures.shape.image.data).toHaveLength(shape.length)
    expect(textures.detail.image.data).toHaveLength(detail.length)
    expect(shape.findIndex((value, index) => value !== textures.shape.image.data![index])).toBe(-1)
    expect(detail.findIndex((value, index) => value !== textures.detail.image.data![index])).toBe(-1)
    // About a second of noise, twice: the default 5 s can run out on a loaded machine.
  }, 30_000)
})
