import { DataUtils, Matrix4, PerspectiveCamera, Group, LinearFilter, LinearMipmapLinearFilter, type Texture } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { createFourierPlan, inverseTransform2D } from '../src/waves/fft.js'
import {
  angularFrequency,
  directionalSpreading,
  donelanBannerSpreading,
  jonswapSpectrum,
  seawaterDensity,
  seawaterSurfaceTension,
  significantWaveHeight,
  swellFrequencySpectrum,
  wavenumberSpectrum,
  type SeaStateOptions,
} from '../src/waves/spectrum.js'
import { inverseStandardNormal, WAVE_BREAKING_SHARE, WAVE_CHOPPINESS, WAVE_FOAM_LIFETIME_SECONDS } from '../src/waves/foam.js'
import { bitReversed, createFourierStages, foamKept, FOURIER_STAGE_STEPS, fourierStageIndices, type IndexArithmetic } from '../src/waves/WaveComputeField.js'
import { WAVE_CASCADE_LENGTHS_METERS, WAVE_REPEAT_PERIOD_SECONDS, WaveField } from '../src/waves/WaveField.js'
import { whitecapCoverage } from '../src/optics.js'
import { eastNorthAt, WAVE_COMPUTE_GRID_SIZE, WaveSurface } from '../src/waves/WaveSurface.js'

const openOcean: SeaStateOptions = {
  windSpeedMetersPerSecond: 10,
  windDirectionDegrees: 270,
  fetchKilometers: 300,
  temperatureCelsius: 15,
  salinityPartsPerThousand: 35,
}

describe('inverse FFT', () => {
  it('turns one wavenumber into a plane wave', () => {
    const size = 8
    const plan = createFourierPlan(size)
    const data = new Float64Array(size * size * 2)

    // X[row 0, column 1] = 1: x[r, c] = e^(2πi c / N).
    data[1 * 2] = 1
    inverseTransform2D(data, plan)
    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) {
        const index = (row * size + column) * 2

        expect(data[index]).toBeCloseTo(Math.cos((2 * Math.PI * column) / size), 10)
        expect(data[index + 1]).toBeCloseTo(Math.sin((2 * Math.PI * column) / size), 10)
      }
    }
  })

  it('refuses sizes that are not powers of two', () => {
    expect(() => createFourierPlan(48)).toThrow('must be a power of two')
  })
})

describe('wave spectrum', () => {
  it('gives seawater its density and surface tension', () => {
    expect(seawaterDensity(15, 35)).toBeCloseTo(1026, 0)
    expect(seawaterDensity(4, 0)).toBeCloseTo(1000, 0)
    expect(seawaterSurfaceTension(20, 0)).toBeCloseTo(0.0726, 3)
  })

  it('makes long waves gravity waves and the shortest capillary ripples', () => {
    const capillary = 0.074 / 1025

    // A 100 m wave: about 8 s.
    expect((2 * Math.PI) / angularFrequency((2 * Math.PI) / 100, capillary)).toBeCloseTo(8, 0)
    // At 1 cm, surface tension dominates: well faster than gravity alone.
    const wavenumber = (2 * Math.PI) / 0.01

    expect(angularFrequency(wavenumber, capillary)).toBeGreaterThan(1.5 * Math.sqrt(9.81 * wavenumber))
  })

  it('peaks where JONSWAP says and grows with the wind', () => {
    const peak = 22 * (9.81 ** 2 / (10 * 300_000)) ** (1 / 3)

    expect(jonswapSpectrum(peak, 10, 300_000)).toBeGreaterThan(jonswapSpectrum(peak * 1.5, 10, 300_000))
    expect(jonswapSpectrum(peak, 10, 300_000)).toBeGreaterThan(jonswapSpectrum(peak * 0.7, 10, 300_000))
    expect(jonswapSpectrum(1, 0, 300_000)).toBe(0)
  })

  it('reaches about the fetch-limited wave height (2.8 m at 10 m/s over 300 km)', () => {
    // The fetch law g Hs / U² = 0.0016 (g F / U²)^0.5 fits the measurements; the JONSWAP shape with its fitted α and ωp
    // integrates to some 40 % more. Either is a sea of 3 to 4 m.
    const expected = 0.0016 * 10 * Math.sqrt(300_000 / 9.81)

    expect(significantWaveHeight(openOcean)).toBeGreaterThan(expected * 0.8)
    expect(significantWaveHeight(openOcean)).toBeLessThan(expected * 1.5)
  })

  it('spreads the energy around the wind, integrating to one', () => {
    let sum = 0

    for (let step = 0; step < 1000; step++) sum += directionalSpreading(-Math.PI + ((step + 0.5) / 1000) * 2 * Math.PI) * ((2 * Math.PI) / 1000)

    expect(sum).toBeCloseTo(1, 3)
    // A westerly: waves run east (+x), not north.
    expect(wavenumberSpectrum(0.05, 0, openOcean)).toBeGreaterThan(wavenumberSpectrum(0, 0.05, openOcean) * 10)
  })
})

describe('Donelan-Banner spreading and swell', () => {
  const integrate = (spreading: (angle: number) => number) => {
    let sum = 0

    for (let step = 0; step < 4000; step++) sum += spreading(-Math.PI + ((step + 0.5) / 4000) * 2 * Math.PI) * ((2 * Math.PI) / 4000)

    return sum
  }

  it('integrates to one at every frequency, narrowest at the peak', () => {
    for (const ratio of [0.4, 0.8, 1, 1.3, 2, 5, 20]) expect(integrate(angle => donelanBannerSpreading(angle, ratio, 1))).toBeCloseTo(1, 3)

    // The share within 30° of downwind: most at the peak, less for shorter waves.
    const within = (ratio: number) => integrate(angle => (Math.abs(angle) < Math.PI / 6 ? donelanBannerSpreading(angle, ratio, 1) : 0))

    expect(within(1)).toBeGreaterThan(0.75)
    expect(within(4)).toBeLessThan(within(1) * 0.7)
    // Periodic: a turn either way is the same direction.
    expect(donelanBannerSpreading(3 * Math.PI, 2, 1)).toBeCloseTo(donelanBannerSpreading(Math.PI, 2, 1), 9)
  })

  it('holds the swell height asked, at its period', () => {
    const swell = { heightMeters: 2, periodSeconds: 12, directionDegrees: 200 }
    let variance = 0
    let peak = 0
    let peakFrequency = 0

    for (let step = 0; step < 4000; step++) {
      const frequency = ((step + 0.5) / 4000) * 4
      const density = swellFrequencySpectrum(frequency, swell)

      variance += density * (4 / 4000)
      if (density > peak) [peak, peakFrequency] = [density, frequency]
    }

    expect(4 * Math.sqrt(variance)).toBeCloseTo(2, 2)
    expect(peakFrequency).toBeCloseTo((2 * Math.PI) / 12, 1)
    // Wind and swell add their variances.
    const withSwell = significantWaveHeight({ ...openOcean, swell })

    expect(withSwell).toBeCloseTo(Math.hypot(significantWaveHeight(openOcean), 2), 6)
    // From the south-south-west: the swell runs north-north-east (+y mostly).
    const still = { ...openOcean, windSpeedMetersPerSecond: 0, swell }
    const k = (2 * Math.PI) / 12 / Math.sqrt(9.81) // ω / √g, squared: the deep-water wavenumber
    const wavenumber = k * k
    const towards = (degrees: number) => [Math.sin((degrees * Math.PI) / 180) * wavenumber, Math.cos((degrees * Math.PI) / 180) * wavenumber] as const

    expect(wavenumberSpectrum(...towards(20), still)).toBeGreaterThan(wavenumberSpectrum(...towards(110), still) * 100)
  })

  it('gives the simulated grid the swell height asked, whatever cells catch its narrow peak', () => {
    for (const periodSeconds of [8, 12, 17]) {
      const field = new WaveField()
      const swell = { heightMeters: 1.5, periodSeconds, directionDegrees: 250 }

      field.setSeaState({ ...openOcean, windSpeedMetersPerSecond: 0, swell })
      const internals = field as unknown as { amplitudes: Float64Array[]; gaussians: Float64Array[] }
      let variance = 0

      internals.amplitudes.forEach((amplitudes, cascade) => {
        const gaussians = internals.gaussians[cascade]!

        for (let index = 0; index < amplitudes.length; index += 2) {
          const squared = gaussians[index]! ** 2 + gaussians[index + 1]! ** 2

          if (squared > 0) variance += (4 * (amplitudes[index]! ** 2 + amplitudes[index + 1]! ** 2)) / squared
        }
      })
      expect(4 * Math.sqrt(variance)).toBeCloseTo(1.5, 2)
    }
  })
})

describe('WaveField', () => {
  it('draws slopes whose variance matches the spectrum', () => {
    // Averaged over seeds: each draw is random, the mean must be the spectrum's.
    const ratios = [1, 2, 3, 4, 5, 6, 7, 8].map(seed => {
      const field = new WaveField({ seed })

      field.setSeaState(openOcean)
      field.update(12.5)
      const cascade = field.cascades[1]!
      const halves = cascade.slopes
      let sum = 0

      for (let index = 0; index < halves.length; index++) sum += DataUtils.fromHalfFloat(halves[index]!) ** 2

      return sum / (halves.length / 2) / cascade.meanSquareSlope
    })
    const mean = ratios.reduce((total, ratio) => total + ratio, 0) / ratios.length

    expect(mean).toBeGreaterThan(0.8)
    expect(mean).toBeLessThan(1.25)
  })

  it('moves each wave along its own direction, downwind', () => {
    const field = new WaveField()

    field.setSeaState(openOcean)
    const internals = field as unknown as { amplitudes: Float64Array[]; frequencies: Float64Array[]; activeCells: Uint32Array[] }
    // One wave in the second cascade, running east (+x): column 4, row 0.
    const size = field.gridSize
    const cascade = field.cascades[1]!
    const index = 4

    internals.amplitudes[1]!.fill(0)
    internals.amplitudes[1]![index * 2] = 1
    internals.activeCells[1] = Uint32Array.from([index, size - 4])
    ;(field as unknown as { nonzeroRows: Uint8Array[] }).nonzeroRows[1] = Uint8Array.from({ length: size }, (_value, row) => (row === 0 ? 1 : 0))
    const wavenumber = (2 * Math.PI * 4) / cascade.lengthMeters
    const speed = internals.frequencies[1]![index]! / wavenumber
    const peakColumn = (time: number): number => {
      field.update(time)
      const halves = cascade.slopes
      let best = 0

      for (let column = 0; column < size; column++) {
        if (DataUtils.fromHalfFloat(halves[column * 2]!) > DataUtils.fromHalfFloat(halves[best * 2]!)) best = column
      }

      return best
    }
    const texelMeters = cascade.lengthMeters / size
    const start = peakColumn(0)

    // Two texels later: the crest has moved two columns east.
    expect((peakColumn((2 * texelMeters) / speed) - start + size) % size).toBe(2)
  })

  it('splits the wavenumbers between cascades without overlap', () => {
    const field = new WaveField()

    for (let index = 1; index < field.cascades.length; index++) {
      expect(field.cascades[index]!.minimumWavenumber).toBe(field.cascades[index - 1]!.maximumWavenumber)
    }
  })

  it('draws the same sea for the same seed, and a calm one in still air', () => {
    const firstField = new WaveField({ seed: 7 })
    const secondField = new WaveField({ seed: 7 })

    firstField.setSeaState(openOcean)
    secondField.setSeaState(openOcean)
    firstField.update(3)
    secondField.update(3)
    expect(firstField.cascades[1]!.slopes).toEqual(secondField.cascades[1]!.slopes)
    const still = new WaveField()

    still.setSeaState({ ...openOcean, windSpeedMetersPerSecond: 0 })
    expect(still.cascades.every(cascade => cascade.meanSquareSlope === 0)).toBe(true)
  })
  it('gives a wave the same phase on a grid of any size, so every device and quality level draws the same long waves', () => {
    const gaussiansOf = (field: WaveField) => (field as unknown as { gaussians: Float64Array[] }).gaussians
    const small = new WaveField({ seed: 3, gridSize: 32 })
    const large = new WaveField({ seed: 3, gridSize: 256 })
    let compared = 0

    for (const [waveX, waveY] of [
      [1, 0],
      [-3, 5],
      [7, -7],
      [-16, -2],
      [2, 1],
      [-4, 3],
    ] as const) {
      const at = (field: WaveField) => {
        const size = field.gridSize
        const index = ((waveY + size) % size) * size + ((waveX + size) % size)

        return gaussiansOf(field).map(values => [values[index * 2], values[index * 2 + 1]])
      }
      // Drawn only in each cascade's band (elsewhere no wave, 0): compared where both grids hold the wave.
      const [smallValues, largeValues] = [at(small), at(large)]

      smallValues.forEach((values, cascade) => {
        if (values[0] === 0 || largeValues[cascade]![0] === 0) return

        compared++
        expect(values).toEqual(largeValues[cascade])
      })
    }

    expect(compared).toBeGreaterThan(2)
    // Another seed, another sea.
    expect(gaussiansOf(new WaveField({ seed: 4, gridSize: 32 }))[0]![2]).not.toBe(gaussiansOf(small)[0]![2])
    expect(gaussiansOf(small)[0]![2]).not.toBe(0)
  })
})

describe('WaveSurface', () => {
  it('lays the plane under the camera, with east and north along the ellipsoid', () => {
    const { east, north, up } = eastNorthAt({ x: 6378137, y: 0, z: 0 } as never)

    expect(east.distanceTo({ x: 0, y: 1, z: 0 } as never)).toBeCloseTo(0, 9)
    expect(north.distanceTo({ x: 0, y: 0, z: 1 } as never)).toBeCloseTo(0, 9)
    expect(up.distanceTo({ x: 1, y: 0, z: 0 } as never)).toBeCloseTo(0, 9)

    const surface = new WaveSurface()
    const earth = new Group()

    earth.updateMatrixWorld()
    const camera = new PerspectiveCamera()

    camera.position.set(6378137 + 500, 0, 0)
    camera.updateMatrixWorld()
    surface.update(0.016, camera, earth)
    const offset = (surface as unknown as { cameraFromAnchor: { value: { length(): number } } }).cameraFromAnchor.value

    expect(offset.length()).toBe(0)
    // Moving 5 km keeps the anchor; 30 km lays it again.
    camera.position.set(6378137 + 500, 5000, 0)
    camera.updateMatrixWorld()
    surface.update(0.016, camera, earth)
    expect(offset.length()).toBeCloseTo(5000, 3)
    camera.position.set(6378137 + 500, 35_000, 0)
    camera.updateMatrixWorld()
    surface.update(0.016, camera, earth)
    expect(offset.length()).toBe(0)
    expect(new Matrix4().identity().equals(earth.matrixWorld)).toBe(true)
    // From orbit no wave shows: nothing is simulated.
    camera.position.set(6378137 + 400_000, 0, 0)
    camera.updateMatrixWorld()
    expect(surface.update(0.016, camera, earth)).toBe(false)
  })
  it('sizes and steps the CPU simulation (WebGL2) by the quality level', () => {
    const surface = new WaveSurface({ computeGridSize: 256, seed: 5 })

    surface.setSeaState(openOcean)
    expect(surface.field.gridSize).toBe(64)
    const earth = new Group()

    earth.updateMatrixWorld()
    const camera = new PerspectiveCamera()

    camera.position.set(6378137 + 500, 0, 0)
    camera.updateMatrixWorld()
    const before = surface.field

    surface.setLevel({ computeGridSize: 128, framesPerSimulationStep: 2 })
    expect(surface.field.gridSize).toBe(32)
    expect(surface.field).not.toBe(before)
    expect(surface.field.seed).toBe(5)
    expect(surface.field.cascades[0]!.meanSquareSlope).toBeGreaterThan(0)
    const samplers = surface as unknown as { surfaceSampler: { value: Texture } }

    expect(samplers.surfaceSampler.value).toBe(surface.field.texture)
    let steps = 0
    const update = surface.field.update.bind(surface.field)

    surface.field.update = (time: number) => {
      steps++
      update(time)
    }
    for (let frame = 0; frame < 6; frame++) surface.update(0.016, camera, earth)

    // The first update steps at once, then every other one.
    expect(steps).toBe(3)
    surface.setLevel({ computeGridSize: 64 })
    expect(surface.field.gridSize).toBe(32)
    expect(new WaveSurface({ computeGridSize: 128, gridSize: 64 }).field.gridSize).toBe(64)
  })
})

const numbers: IndexArithmetic<number> = {
  add: (value, other) => value + other,
  multiply: (value, factor) => value * factor,
  divide: (value, divisor) => Math.floor(value / divisor),
  modulo: (value, divisor) => value % divisor,
}

/** Per stage, per invocation: what `fourierStageIndices` gives, the first stage's reads bit-reversed. */
const linePlans = new Map<number, Array<Array<{ reads: number[]; writes: number[]; twiddles: number[] }>>>()

const linePlan = (size: number) => {
  let plan = linePlans.get(size)

  if (plan === undefined) {
    plan = createFourierStages(size).map((stage, stageIndex) =>
      Array.from({ length: size / 4 }, (_value, invocation) => {
        const { elements, twiddles } = fourierStageIndices(stage, size, invocation, numbers)

        return { reads: stageIndex === 0 ? elements.map(position => bitReversed(position, size, numbers)) : elements, writes: elements, twiddles }
      }),
    )
    linePlans.set(size, plan)
  }

  return plan
}

/**
 * One line of the GPU's inverse FFT (`WaveComputeField`'s transform) replayed on the CPU, its invocations one after the
 * other with a barrier between stages: every position holds interleaved complex values, all transformed alike.
 */
const emulateGpuLine = (input: Float64Array[], size: number): Float64Array[] => {
  const twiddles = Float32Array.from(createFourierPlan(size).twiddles)
  const stages = createFourierStages(size)
  let memory = input

  linePlan(size).forEach((invocations, stageIndex) => {
    const steps = FOURIER_STAGE_STEPS[stages[stageIndex]!.radix]
    const next: Float64Array[] = new Array(size)

    for (const { reads, writes, twiddles: twiddleIndices } of invocations) {
      const values = reads.map(position => memory[position]!.slice())

      for (const step of steps) {
        for (const [top, bottom, slot] of step) {
          const twiddle = twiddleIndices[slot]!
          const wr = twiddles[twiddle * 2]!
          const wi = twiddles[twiddle * 2 + 1]!
          const topValue = values[top]!
          const bottomValue = values[bottom]!

          for (let lane = 0; lane < topValue.length; lane += 2) {
            const productReal = wr * bottomValue[lane]! - wi * bottomValue[lane + 1]!
            const productImaginary = wr * bottomValue[lane + 1]! + wi * bottomValue[lane]!
            const [real, imaginary] = [topValue[lane]!, topValue[lane + 1]!]

            topValue[lane] = real + productReal
            topValue[lane + 1] = imaginary + productImaginary
            bottomValue[lane] = real - productReal
            bottomValue[lane + 1] = imaginary - productImaginary
          }
        }
      }

      writes.forEach((position, slot) => (next[position] = values[slot]!))
    }

    memory = next
  })

  return memory
}

/** The GPU pipeline (`WaveComputeField`) replayed on the CPU: advance, then the row and the column transforms. */
const simulateGpu = (field: WaveField, timeSeconds: number): { surface: Float64Array; fold: Float64Array } => {
  const size = field.gridSize
  const cells = size * size
  const count = cells * field.cascades.length
  const spectrum = new Float32Array(count * 4)
  const waves = new Float32Array(count * 4)

  field.writeSpectrum(spectrum)
  field.writeWaves(waves)
  const surface = new Float64Array(count * 4)
  const fold = new Float64Array(count * 4)

  for (let index = 0; index < count; index++) {
    const [ar, ai, br, bi] = spectrum.subarray(index * 4, index * 4 + 4)
    const [kx, ky, omega, inverse] = waves.subarray(index * 4, index * 4 + 4)
    // As the GPU: whole cycles over the period times the share of it gone, in 32-bit, reduced to one cycle.
    const share = Math.fround((timeSeconds % WAVE_REPEAT_PERIOD_SECONDS) / WAVE_REPEAT_PERIOD_SECONDS)
    const cycles = Math.fround(omega! * share)
    const phase = (cycles - Math.floor(cycles)) * 2 * Math.PI
    const cosine = Math.cos(phase)
    const sine = Math.sin(phase)
    const hr = ar! * cosine + ai! * sine + br! * cosine - bi! * sine
    const hi = ai! * cosine - ar! * sine + br! * sine + bi! * cosine
    const xx = kx! * kx! * inverse!
    const yy = ky! * ky! * inverse!
    const xy = kx! * ky! * inverse!

    surface.set([-ky! * hr - kx! * hi, kx! * hr - ky! * hi, xx * hr - yy * hi, xx * hi + yy * hr], index * 4)
    const dr = (kx! * hi + ky! * hr) * inverse!
    const di = (ky! * hi - kx! * hr) * inverse!

    fold.set([xy * hr - hi, xy * hi + hr, dr, di], index * 4)
  }

  // Each cell's four complex lanes: [slopes, ∂Dx/∂x + i ∂Dy/∂y] from `surface`, [∂Dx/∂y + i height, Dx + i Dy] from `fold`.
  for (const horizontal of [true, false]) {
    for (let cascade = 0; cascade < field.cascades.length; cascade++) {
      for (let across = 0; across < size; across++) {
        const at = (position: number): number => cascade * cells + (horizontal ? across * size + position : position * size + across)
        const line = Array.from({ length: size }, (_value, position) =>
          Float64Array.from([...surface.subarray(at(position) * 4, at(position) * 4 + 4), ...fold.subarray(at(position) * 4, at(position) * 4 + 4)]),
        )

        emulateGpuLine(line, size).forEach((value, position) => {
          surface.set(value.subarray(0, 4), at(position) * 4)
          fold.set(value.subarray(4, 8), at(position) * 4)
        })
      }
    }
  }

  return { surface, fold }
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

        return new Promise<void>(resolve => (finish = resolve))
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

describe('the foam texture', () => {
  it('tiles seamlessly, holds the cells over their full range and a streak noise centred on a half', async () => {
    const { createFoamTextureData } = await import('../src/waves/foamTexture.js')
    const size = 64
    const data = createFoamTextureData(size)

    expect(createFoamTextureData(size)).toBe(data)
    const at = (column: number, row: number, channel: number): number => data[(row * size + column) * 4 + channel]!
    let red = [255, 0]
    let green = 0

    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) {
        red = [Math.min(red[0]!, at(column, row, 0)), Math.max(red[1]!, at(column, row, 0))]
        green += at(column, row, 1) / 255 / (size * size)
      }
    }

    expect(red[0]).toBeLessThan(60)
    expect(red[1]).toBeGreaterThan(200)
    expect(green).toBeGreaterThan(0.4)
    expect(green).toBeLessThan(0.6)
    // Across the seam the texels change no more than between neighbours inside the tile.
    for (const channel of [0, 1]) {
      let inside = 0
      let seam = 0

      for (let row = 0; row < size; row++) {
        inside = Math.max(inside, Math.abs(at(1, row, channel) - at(0, row, channel)))
        seam = Math.max(seam, Math.abs(at(0, row, channel) - at(size - 1, row, channel)))
      }

      expect(seam).toBeLessThanOrEqual(inside * 1.5 + 8)
    }
  })
})
