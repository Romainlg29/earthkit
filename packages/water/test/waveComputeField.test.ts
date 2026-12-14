import { DataUtils, PerspectiveCamera, Group, LinearFilter, LinearMipmapLinearFilter, type Texture } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { createFourierPlan, inverseTransform2D } from '../src/waves/fft.js'
import { type SeaStateOptions } from '../src/waves/spectrum.js'
import { inverseStandardNormal, WAVE_BREAKING_SHARE, WAVE_CHOPPINESS, WAVE_FOAM_LIFETIME_SECONDS } from '../src/waves/foam.js'
import { bitReversed, createFourierStages, foamKept } from '../src/waves/WaveComputeField.js'
import { WAVE_CASCADE_LENGTHS_METERS, WAVE_REPEAT_PERIOD_SECONDS, WaveField } from '../src/waves/WaveField.js'
import { whitecapCoverage } from '../src/optics.js'
import { WAVE_COMPUTE_GRID_SIZE } from '../src/waves/waveSurfaceDefinitions.js'
import { WaveSurface } from '../src/waves/WaveSurface.js'

import { emulateGpuLine, linePlan, numbers, simulateGpu } from './helpers/gpuEmulation.js'

const openOcean: SeaStateOptions = {
  windSpeedMetersPerSecond: 10,
  windDirectionDegrees: 270,
  fetchKilometers: 300,
  temperatureCelsius: 15,
  salinityPartsPerThousand: 35,
}

describe('WaveComputeField', () => {
  it('takes the stages two at a time, one alone first when log2 of the size is odd', () => {
    expect(createFourierStages(4)).toEqual([{ radix: 4, half: 1 }])
    expect(createFourierStages(256).map(stage => stage.radix)).toEqual([4, 4, 4, 4])
    expect(createFourierStages(512)).toEqual([
      { radix: 2, half: 1 },
      { radix: 4, half: 2 },
      { radix: 4, half: 8 },
      { radix: 4, half: 32 },
      { radix: 4, half: 128 },
    ])
    expect(() => createFourierStages(48)).toThrow(/power of two/)
    for (let position = 0; position < 512; position++) expect(bitReversed(position, 512, numbers)).toBe(createFourierPlan(512).reversed[position])
  })

  it('shares out every position once per stage, the last stage writing invocation + k · size / 4', () => {
    for (const size of [4, 8, 16, 32, 64, 128, 256, 512]) {
      const plan = linePlan(size)

      plan.forEach((invocations, stageIndex) => {
        for (const positions of [invocations.flatMap(invocation => invocation.reads), invocations.flatMap(invocation => invocation.writes)]) {
          expect([...positions].sort((left, right) => left - right)).toEqual(Array.from({ length: size }, (_value, index) => index))
        }

        for (const { twiddles } of invocations) for (const twiddle of twiddles) expect(twiddle).toBeLessThan(size / 2)

        if (stageIndex === plan.length - 1) {
          invocations.forEach(({ writes }, invocation) => expect(writes).toEqual([0, 1, 2, 3].map(k => invocation + k * (size / 4))))
        }
      })
    }
  })
})

describe('WaveComputeField, inversion', () => {
  it('inverts like the CPU transform at every size the GPU runs', () => {
    for (const size of [4, 8, 16, 32, 64, 128, 256, 512]) {
      const input = Array.from({ length: size }, (_value, index) =>
        Float64Array.from([Math.sin(index * 1.7) + index * 0.01, Math.cos(index * 0.3 + 1), (index % 7) - 3, Math.sin(index * index)]),
      )
      const output = emulateGpuLine(input, size)

      // The CPU's transform of one row; with the other rows zero, its columns repeat it down the grid.
      for (const lane of [0, 2]) {
        const grid = new Float64Array(size * size * 2)

        input.forEach((value, index) => grid.set(value.subarray(lane, lane + 2), index * 2))
        inverseTransform2D(grid, createFourierPlan(size))
        let scale = 0
        let error = 0

        for (let index = 0; index < size; index++) {
          for (let part = 0; part < 2; part++) {
            scale = Math.max(scale, Math.abs(grid[index * 2 + part]!))
            error = Math.max(error, Math.abs(output[index]![lane + part]! - grid[index * 2 + part]!))
          }
        }

        // The twiddles are 32-bit floats, as on the GPU.
        expect(error).toBeLessThan(scale * 1e-6)
      }
    }
  })

  it('computes the same slopes as the CPU path', () => {
    const field = new WaveField({ seed: 3 })

    field.setSeaState(openOcean)
    field.update(7.25)
    const { surface } = simulateGpu(field, 7.25)
    const cells = field.gridSize ** 2

    field.cascades.forEach((cascade, cascadeIndex) => {
      let error = 0
      let scale = 0

      for (let cell = 0; cell < cells; cell++) {
        for (let axis = 0; axis < 2; axis++) {
          const gpu = surface[(cascadeIndex * cells + cell) * 4 + axis]!

          error = Math.max(error, Math.abs(gpu - DataUtils.fromHalfFloat(cascade.slopes[cell * 2 + axis]!)))
          scale = Math.max(scale, Math.abs(gpu))
        }
      }

      // Half floats on the CPU side: three significant digits.
      expect(error).toBeLessThan(scale * 2e-3 + 1e-6)
    })
  })
})

describe('WaveComputeField, slopes and whitecaps', () => {
  it('folds the crests over the whitecap share of the sea', () => {
    const storm: SeaStateOptions = { ...openOcean, windSpeedMetersPerSecond: 15 }
    const coverage = whitecapCoverage(15)
    const shares = [1, 2, 3, 4].map(seed => {
      const field = new WaveField({ seed })

      field.setSeaState(storm)
      const { surface, fold } = simulateGpu(field, 4)
      const cells = field.gridSize ** 2
      const variance = field.cascades.reduce((sum, cascade) => sum + cascade.meanSquareSlope, 0)
      const threshold = 1 + WAVE_CHOPPINESS * inverseStandardNormal(coverage) * Math.sqrt(variance)
      // The sea at each cell of the shortest cascade, the others sampled at the same place (nearest texel).
      let folded = 0

      for (let cell = 0; cell < cells; cell++) {
        const x = (cell % field.gridSize) / field.gridSize
        const y = Math.floor(cell / field.gridSize) / field.gridSize
        let xx = 0
        let yy = 0
        let xy = 0

        field.cascades.forEach((cascade, cascadeIndex) => {
          const scale = field.cascades.at(-1)!.lengthMeters / cascade.lengthMeters
          const column = Math.floor((x * scale + 0.37 * cascadeIndex) * field.gridSize) % field.gridSize
          const row = Math.floor((y * scale + 0.61 * cascadeIndex) * field.gridSize) % field.gridSize
          const index = cascadeIndex * cells + row * field.gridSize + column

          xx += surface[index * 4 + 2]!
          yy += surface[index * 4 + 3]!
          xy += fold[index * 4]!
        })
        const jacobian = (1 - WAVE_CHOPPINESS * xx) * (1 - WAVE_CHOPPINESS * yy) - WAVE_CHOPPINESS ** 2 * xy * xy

        if (jacobian < threshold) folded++
      }

      return folded / cells
    })
    const share = shares.reduce((sum, value) => sum + value, 0) / shares.length

    expect(share).toBeGreaterThan(coverage * 0.6)
    expect(share).toBeLessThan(coverage * 1.6)
  })
})

describe('WaveComputeField, the GPU and the CPU', () => {
  it('moves to the GPU under WebGPU and back to the CPU without it, with the same sampling', () => {
    const surface = new WaveSurface()

    surface.setSeaState(openOcean)
    const earth = new Group()

    earth.updateMatrixWorld()
    const camera = new PerspectiveCamera()

    camera.position.set(6378137 + 300, 0, 0)
    camera.updateMatrixWorld()
    const dispatched: unknown[] = []
    const webgpu = { backend: { isWebGPUBackend: true }, compute: (kernels: unknown) => void dispatched.push(kernels) } as unknown as WebGPURenderer
    const webgl = { backend: { isWebGLBackend: true } } as unknown as WebGPURenderer
    const samplers = surface as unknown as { surfaceSampler: { value: Texture }; foldSampler: { value: Texture } }
    const cpuFold = samplers.foldSampler.value

    surface.update(0.016, camera, earth, webgpu)
    const compute = surface.compute!

    expect(compute).not.toBeNull()
    // One submit a frame: all the dispatches at once.
    expect(dispatched).toHaveLength(1)
    expect(samplers.surfaceSampler.value).toBe(compute.surfaceTexture)
    // Shaders built before the swap keep the placeholder's sampling: it must match the GPU textures'. The sampler
    // follows the texture swapped in, so only the minification differs: the GPU's surface and foam are mipmapped.
    for (const [before, after] of [
      [surface.field.texture, compute.surfaceTexture],
      [cpuFold, compute.foldTexture],
      [cpuFold, compute.foamTexture],
    ] as const) {
      expect([before.wrapS, before.wrapT, before.magFilter, before.type]).toEqual([after.wrapS, after.wrapT, after.magFilter, after.type])
    }

    expect([compute.surfaceTexture.minFilter, compute.foamTexture.minFilter, compute.foldTexture.minFilter]).toEqual([
      LinearMipmapLinearFilter,
      LinearMipmapLinearFilter,
      LinearFilter,
    ])
    // The transforms, then one downsampling a level of the 256-texel chain.
    expect(compute.computeNodes).toHaveLength(2 + 8)
    // The GPU simulates finer tiles: the fades follow its texels.
    const texelSizes = (surface as unknown as { texelSizes: { value: number }[] }).texelSizes

    expect(texelSizes[0]!.value).toBeCloseTo(WAVE_CASCADE_LENGTHS_METERS[0] / WAVE_COMPUTE_GRID_SIZE, 9)
    surface.update(0.016, camera, earth, webgl)
    expect(texelSizes[0]!.value).toBeCloseTo(WAVE_CASCADE_LENGTHS_METERS[0] / surface.field.gridSize, 9)
    expect(surface.compute).toBeNull()
    expect(samplers.surfaceSampler.value).toBe(surface.field.texture)
    expect(samplers.foldSampler.value).toBe(cpuFold)
    surface.dispose()
  })
})

describe('WaveComputeField, compiling in the background', () => {
  it('draws the CPU waves while the GPU simulation compiles in the background, then moves to the GPU', async () => {
    const surface = new WaveSurface()

    surface.setSeaState(openOcean)
    const earth = new Group()

    earth.updateMatrixWorld()
    const camera = new PerspectiveCamera()

    camera.position.set(6378137 + 300, 0, 0)
    camera.updateMatrixWorld()
    const dispatched: unknown[] = []
    let finish = (): void => {}
    const compiling: unknown[][] = []
    const started: Promise<unknown>[] = []
    let readied = 0

    Object.assign(surface.compilationHooks, { onStart: (compiled: Promise<unknown>) => void started.push(compiled), onReady: () => void readied++ })
    const webgpu = {
      backend: { isWebGPUBackend: true },
      compute: (kernels: unknown) => void dispatched.push(kernels),
      compileComputeAsync: (nodes: unknown[]) => {
        compiling.push(nodes)

        return new Promise<void>(resolve => {
          finish = resolve
        })
      },
    } as unknown as WebGPURenderer
    const cpuTexture = surface.field.texture
    const samplers = surface as unknown as { surfaceSampler: { value: Texture } }

    surface.update(0.016, camera, earth, webgpu)
    surface.update(0.016, camera, earth, webgpu)
    // Nothing dispatched, the CPU's sea drawn, one compilation of the whole simulation started.
    expect(surface.compute).toBeNull()
    expect(dispatched).toHaveLength(0)
    expect(samplers.surfaceSampler.value).toBe(cpuTexture)
    expect(compiling).toHaveLength(1)
    expect(compiling[0]).toHaveLength(2 + 8)
    expect(started).toHaveLength(1)
    // A sea state set meanwhile reaches the simulation that will draw.
    const pending = (surface as unknown as { pendingCompute: { spectrum: WaveField } }).pendingCompute.spectrum
    const calmerVariance = pending.cascades[3]!.heightVariance

    surface.setSeaState({ ...openOcean, windSpeedMetersPerSecond: 25 })
    finish()
    await started[0]
    expect(readied).toBe(1)
    surface.update(0.016, camera, earth, webgpu)
    const compute = surface.compute!

    expect(compute).not.toBeNull()
    expect(dispatched).toHaveLength(1)
    expect(samplers.surfaceSampler.value).toBe(compute.surfaceTexture)
    expect((surface as unknown as { computeSpectrum: WaveField }).computeSpectrum).toBe(pending)
    expect(pending.cascades[3]!.heightVariance).toBeGreaterThan(calmerVariance)
    surface.dispose()
  })
})

describe('WaveComputeField, wave cycles and foam', () => {
  it('rounds each wave to whole cycles over the repeat period', () => {
    const field = new WaveField()

    field.setSeaState(openOcean)
    const before = field.cascades[1]!.slopes.slice()

    field.update(5)
    const first = field.cascades[1]!.slopes.slice()

    field.update(5 + WAVE_REPEAT_PERIOD_SECONDS)
    expect(field.cascades[1]!.slopes).toEqual(first)
    expect(first).not.toEqual(before)
  })

  it('transforms the height and the displacement, which carries its variance east and north', () => {
    const field = new WaveField({ seed: 5 })

    field.setSeaState(openOcean)
    const { fold } = simulateGpu(field, 2)
    const cells = field.gridSize ** 2
    const cascade = 0
    let height = 0
    let displacement = 0

    for (let cell = 0; cell < cells; cell++) {
      const index = (cascade * cells + cell) * 4

      height += fold[index + 1]! ** 2
      displacement += fold[index + 2]! ** 2 + fold[index + 3]! ** 2
    }

    // |kx/k|² + |ky/k|² = 1: D east and north hold the height's variance between them, wave by wave.
    expect(displacement / height).toBeCloseTo(1, 6)
    expect(height / cells).toBeGreaterThan(0)
  })

  it('lets the foam fade over its lifetime, and drops it when the clock jumps back', () => {
    expect(foamKept(0)).toBe(1)
    expect(foamKept(WAVE_FOAM_LIFETIME_SECONDS / 4)).toBeCloseTo(Math.exp(-0.25), 9)
    // A long pause (a hidden tab) fades it by a second's worth, not all at once.
    expect(foamKept(60)).toBeCloseTo(Math.exp(-1 / WAVE_FOAM_LIFETIME_SECONDS), 9)
    expect(foamKept(null)).toBe(0)
    expect(foamKept(-1)).toBe(0)
    expect(foamKept(Number.NaN)).toBe(0)
  })

  it('breaks only a share of the whitecap coverage at once: the rest is the foam left behind', () => {
    const surface = new WaveSurface()

    surface.setWhitecapCoverage(0.1)
    const score = (surface as unknown as { whitecapScore: { value: number } }).whitecapScore.value

    expect(score).toBeCloseTo(inverseStandardNormal(0.1 * WAVE_BREAKING_SHARE), 9)
    surface.dispose()
  })
})

describe('WaveComputeField, foam and normals', () => {
  it('leaves the ripples finer than the cascades to the close-up detail, never a negative share', () => {
    const surface = new WaveSurface()

    surface.setSeaState({ windSpeedMetersPerSecond: 10, windDirectionDegrees: 270, fetchKilometers: 300, temperatureCelsius: 15, salinityPartsPerThousand: 35 })
    const unresolved = (surface as unknown as { unresolvedMeanSquareSlope: { value: number } }).unresolvedMeanSquareSlope
    const drawn = surface.field.cascades.reduce((sum, cascade) => sum + cascade.meanSquareSlope, 0)

    expect(unresolved.value).toBe(0)
    surface.setSurfaceMeanSquareSlope(drawn + 0.02)
    expect(unresolved.value).toBeCloseTo(0.02, 9)
    // A calmer sea state keeps the whole slope variance in step.
    surface.setSeaState({ windSpeedMetersPerSecond: 5, windDirectionDegrees: 270, fetchKilometers: 300, temperatureCelsius: 15, salinityPartsPerThousand: 35 })
    const calmer = surface.field.cascades.reduce((sum, cascade) => sum + cascade.meanSquareSlope, 0)

    expect(unresolved.value).toBeCloseTo(drawn + 0.02 - calmer, 9)
    surface.setSurfaceMeanSquareSlope(drawn / 10)
    expect(unresolved.value).toBe(0)
    surface.dispose()
  })

  it('scores the normal distribution', () => {
    expect(inverseStandardNormal(0.5)).toBeCloseTo(0, 9)
    expect(inverseStandardNormal(0.975)).toBeCloseTo(1.959964, 5)
    expect(inverseStandardNormal(0.01)).toBeCloseTo(-2.326348, 5)
    expect(inverseStandardNormal(0)).toBe(-8)
  })
})
