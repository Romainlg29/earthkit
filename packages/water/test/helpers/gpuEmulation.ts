import { createFourierPlan } from '../../src/waves/fft.js'
import { bitReversed, createFourierStages, FOURIER_STAGE_STEPS, fourierStageIndices, type IndexArithmetic } from '../../src/waves/WaveComputeField.js'
import type { WaveField } from '../../src/waves/WaveField.js'
import { WAVE_REPEAT_PERIOD_SECONDS } from '../../src/waves/WaveField.js'

export const numbers: IndexArithmetic<number> = {
  add: (value, other) => value + other,
  multiply: (value, factor) => value * factor,
  divide: (value, divisor) => Math.floor(value / divisor),
  modulo: (value, divisor) => value % divisor,
}

/** Per stage, per invocation: what `fourierStageIndices` gives, the first stage's reads bit-reversed. */
const linePlans = new Map<number, Array<Array<{ reads: number[]; writes: number[]; twiddles: number[] }>>>()

export const linePlan = (size: number) => {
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
export const emulateGpuLine = (input: Float64Array[], size: number): Float64Array[] => {
  const twiddles = Float32Array.from(createFourierPlan(size).twiddles)
  const stages = createFourierStages(size)
  let memory = input

  linePlan(size).forEach((invocations, stageIndex) => {
    const steps = FOURIER_STAGE_STEPS[stages[stageIndex]!.radix]
    const next: Float64Array[] = new Array<Float64Array>(size)

    for (const { reads, writes, twiddles: twiddleIndices } of invocations) {
      const values: Float64Array[] = []

      for (const position of reads) values.push(memory[position]!.slice())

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
export const simulateGpu = (field: WaveField, timeSeconds: number): { surface: Float64Array; fold: Float64Array } => {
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
