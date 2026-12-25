import { describe, expect, it } from 'vitest'

import { CLOUD_QUALITY_LEVELS } from '../src/index.js'
import { EVOLUTION_PERIOD, HEAPED_CELL_EVOLUTION_SHARE, VOLUME_EVOLUTION_SHARE } from '../src/cloudNodes.js'
import { cellNoise, cloudNoiseSlices, detailNoise, equalizeVoxels, periodicPerlin, periodicWorley, shapeNoise, stretchVoxels } from '../src/noise.js'

describe('volumetric noise', () => {
  it('repeats seamlessly across the unit cube', () => {
    for (const [x, y, z] of [
      [0.13, 0.57, 0.91],
      [0.5, 0.02, 0.33],
    ] as const) {
      expect(periodicPerlin(x + 1, y, z - 1, 8)).toBeCloseTo(periodicPerlin(x, y, z, 8), 9)
      expect(periodicWorley(x, y + 1, z, 4)).toBeCloseTo(periodicWorley(x, y, z, 4), 9)
      expect(shapeNoise(x, y, z + 1)).toBeCloseTo(shapeNoise(x, y, z), 9)
      expect(cellNoise(x, y - 1, z + 1)).toBeCloseTo(cellNoise(x, y, z), 9)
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

describe('cloud cells', () => {
  it('move by whole tiles over a period of the evolution, so that its wrap shows no jump', () => {
    expect((EVOLUTION_PERIOD * VOLUME_EVOLUTION_SHARE) % 1).toBe(0)
    expect((EVOLUTION_PERIOD * VOLUME_EVOLUTION_SHARE * HEAPED_CELL_EVOLUTION_SHARE) % 1).toBe(0)
  })

  it('leave the share of the sky a cover asks for in clouds, once spread evenly', () => {
    const size = 32
    const voxels = new Uint8Array(size ** 3)

    for (const slice of cloudNoiseSlices(voxels, size, cellNoise)) slice()

    equalizeVoxels(voxels)
    for (const cover of [0.1, 0.25, 0.4]) {
      const covered = voxels.reduce((count, value) => count + (value / 255 > 1 - cover ? 1 : 0), 0) / voxels.length

      expect(Math.abs(covered - cover)).toBeLessThan(0.03)
    }
  })
})

describe('quality levels', () => {
  it('each draw a volume, in fewer steps the lower they are', () => {
    const { ultra, high, low } = CLOUD_QUALITY_LEVELS

    expect(ultra.volumetricSteps).toBeGreaterThan(high.volumetricSteps)
    expect(high.volumetricSteps).toBeGreaterThan(low.volumetricSteps)
    expect(low.volumetricSteps).toBeGreaterThan(0)
  })
})

describe('cloud noise generation', () => {
  it('fills the textures on the main thread, row by row, as the worker fills them', async () => {
    const { generateCloudNoise, fillCloudNoise, CLOUD_SHAPE_NOISE_SIZE, CLOUD_DETAIL_NOISE_SIZE, CLOUD_CELLS_SIZE } = await import('../src/noise.js')
    const textures = await generateCloudNoise(6, null)
    const shape = new Uint8Array(CLOUD_SHAPE_NOISE_SIZE ** 3)
    const detail = new Uint8Array(CLOUD_DETAIL_NOISE_SIZE ** 3)

    const cells = new Uint8Array(CLOUD_CELLS_SIZE ** 3)

    fillCloudNoise({ shape, detail, cells })
    // Compared in a loop: `toEqual` takes seconds on arrays of this size
    expect(textures.shape.image.data).toHaveLength(shape.length)
    expect(textures.detail.image.data).toHaveLength(detail.length)
    expect(shape.findIndex((value, index) => value !== textures.shape.image.data![index])).toBe(-1)
    expect(detail.findIndex((value, index) => value !== textures.detail.image.data![index])).toBe(-1)
    expect(textures.cells.image.data).toHaveLength(cells.length)
    expect(cells.findIndex((value, index) => value !== textures.cells.image.data![index])).toBe(-1)
    // About a second of noise, twice: the default 5 s can run out on a loaded machine.
  }, 30_000)
})
