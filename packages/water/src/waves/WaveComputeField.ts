import { HalfFloatType, LinearFilter, RepeatWrapping } from 'three'
import { cos, float, fract, Fn, instancedArray, instanceIndex, int, ivec2, max, sin, smoothstep, storageTexture, uniform, vec2, vec4, workgroupArray, workgroupBarrier } from 'three/tsl'
import { StorageArrayTexture, type ComputeNode, type Node, type StorageBufferNode, type WebGPURenderer } from 'three/webgpu'

import { createFourierPlan } from './fft.js'
import { WAVE_CHOPPINESS, WAVE_FOAM_LIFETIME_SECONDS } from './foam.js'
import { WAVE_REPEAT_PERIOD_SECONDS, type WaveField } from './WaveField.js'

/**
 * The wave field's per-frame work moved to the GPU (WebGPU compute): the spectrum advanced in time and four real fields
 * transformed by inverse FFTs, for every cascade at once, in 2 dispatches. Besides the slopes it transforms what the CPU
 * path cannot afford: the derivatives of the waves' horizontal displacement (Tessendorf's choppy waves), whose Jacobian
 * shows where the sea folds over and breaks, and the height. The spectrum itself still comes from `WaveField`.
 *
 * The transform is the CPU's (`fft.ts`), radix 2 with the bit reversal folded into the first stage's reads, its stages
 * taken two at a time (`createFourierStages`). Each direction is one dispatch whose workgroups transform a line each in
 * workgroup memory: the row pass advances the spectrum as it reads it, the column pass writes the textures and the foam
 * as it finishes, so the only buffers between them are the row pass's output.
 */
export class WaveComputeField {
  /** Per cascade (one layer each): slopes east and north, then ∂Dx/∂x and ∂Dy/∂y of the displacement per unit choppiness. */
  readonly surfaceTexture: StorageArrayTexture
  /**
   * Per cascade: ∂Dx/∂y (= ∂Dy/∂x) of the displacement per unit choppiness, the height in metres, then the displacement D
   * itself east and north, metres per unit choppiness (the surface moves by -λ D).
   */
  readonly foldTexture: StorageArrayTexture
  /**
   * Per cascade: the foam the cascade's breaking crests left, 0 to 1, in x; and ∂Dx/∂y again in y, so a fragment reads
   * what it needs of a cascade from two textures (this and `surfaceTexture`), the vertices theirs from `foldTexture`.
   * Crests add to the foam as they fold, and it fades over `WAVE_FOAM_LIFETIME_SECONDS` where they have passed, so it
   * trails behind the waves that broke.
   */
  readonly foamTexture: StorageArrayTexture
  /** Φ⁻¹ of the share of each cascade's surface breaking at any moment: how far below its mean the Jacobian falls there. */
  readonly breakingScore = uniform(-8)
  /** Choppiness λ: how far the surface moves towards the crests (`choppinessForWind`). */
  readonly choppiness = uniform(WAVE_CHOPPINESS)
  protected readonly field: WaveField
  /** What the foam keeps of itself this frame: exp(-Δt / lifetime). */
  protected readonly foamKept = uniform(0)
  /** Per cascade: the spread of its Jacobian per unit choppiness, the root of its slope variance. */
  protected readonly cascadeSpreads: StorageBufferNode<'float'>
  protected readonly foam: StorageBufferNode<'float'>
  protected lastTimeSeconds: number | null = null
  /** The time as a share of `WAVE_REPEAT_PERIOD_SECONDS`, reduced in 64-bit on the CPU. */
  protected readonly periodShare = uniform(0)
  protected readonly spectrum: StorageBufferNode<'vec4'>
  protected readonly waves: StorageBufferNode<'vec4'>
  protected readonly kernels: ComputeNode[]
  /** Every storage buffer, freed with the field. */
  protected readonly buffers: ReadonlyArray<{ readonly value: { dispose(): void } }>
  protected uploadedVersion = -1

  constructor(field: WaveField) {
    this.field = field
    const size = field.gridSize
    const layers = field.cascades.length
    const cells = size * size
    const count = cells * layers
    this.surfaceTexture = createStorageTexture(size, layers)
    this.foldTexture = createStorageTexture(size, layers)
    this.foamTexture = createStorageTexture(size, layers)
    this.cascadeSpreads = instancedArray(layers, 'float')
    this.foam = instancedArray(count, 'float')

    this.spectrum = instancedArray(count, 'vec4')
    this.waves = instancedArray(count, 'vec4')
    // Between the row and the column pass, two lanes of complex values: [slopes, ∂Dx/∂x + i ∂Dy/∂y] and
    // [∂Dx/∂y + i height, Dx + i Dy].
    const surface = instancedArray(count, 'vec4')
    const fold = instancedArray(count, 'vec4')
    const { twiddles } = createFourierPlan(size)
    // e^(+2πi j / N) for j below N / 2.
    const twiddleTable = instancedArray(Float32Array.from(twiddles), 'vec2')
    const stages = createFourierStages(size)
    const quarter = size / 4

    // The spectrum at time t of the cell `index`, as the two lanes.
    const advance = (index: Node<'int'>): Lanes => {
      const amplitude = this.spectrum.element(index)
      const wave = this.waves.element(index)
      // Whole cycles over the period times the share of it gone: reduced to one cycle before the sine, exact for days.
      const phase = fract(wave.z.mul(this.periodShare)).mul(2 * Math.PI)
      const cosine = cos(phase).toVar()
      const sine = sin(phase).toVar()
      // h(k, t) = h0(k) e^(-iωt) + conj(h0(-k)) e^(iωt), as on the CPU.
      const heightReal = amplitude.x.mul(cosine).add(amplitude.y.mul(sine)).add(amplitude.z.mul(cosine)).sub(amplitude.w.mul(sine)).toVar()
      const heightImaginary = amplitude.y.mul(cosine).sub(amplitude.x.mul(sine)).add(amplitude.z.mul(sine)).add(amplitude.w.mul(cosine)).toVar()
      const kx = wave.x
      const ky = wave.y
      // The choppy displacement moves the surface by -λ D towards the crests, D = -i k/|k| h (Tessendorf): the
      // derivatives of D are real multiples of h, (kx², ky², kx ky) / |k|.
      const xx = kx.mul(kx).mul(wave.w)
      const yy = ky.mul(ky).mul(wave.w)
      const xy = kx.mul(ky).mul(wave.w)
      // D itself: -i kx/|k| h east plus i times -i ky/|k| h north, packed as one complex value.
      const displacementReal = kx.mul(heightImaginary).add(ky.mul(heightReal)).mul(wave.w)
      const displacementImaginary = ky.mul(heightImaginary).sub(kx.mul(heightReal)).mul(wave.w)
      return [
        vec4(
          ky.negate().mul(heightReal).sub(kx.mul(heightImaginary)),
          kx.mul(heightReal).sub(ky.mul(heightImaginary)),
          xx.mul(heightReal).sub(yy.mul(heightImaginary)),
          xx.mul(heightImaginary).add(yy.mul(heightReal)),
        ).toVar() as unknown as Node<'vec4'>,
        vec4(xy.mul(heightReal).sub(heightImaginary), xy.mul(heightImaginary).add(heightReal), displacementReal, displacementImaginary).toVar() as unknown as Node<'vec4'>,
      ]
    }

    // What the column pass leaves of the cell `index`, (column, row) of `cascade`: the three textures and the foam.
    const resolve = (index: Node<'int'>, cascade: Node<'int'>, column: Node<'int'>, row: Node<'int'>, [value, folded]: Lanes): void => {
      const texel = ivec2(column, row)
      storageTexture(this.surfaceTexture, texel, value).depth(cascade).toStack()
      storageTexture(this.foldTexture, texel, folded).depth(cascade).toStack()
      // This cascade's own Jacobian: its crests break where it folds, past its own spread (see foam.ts).
      const lambda = this.choppiness
      const jacobian = float(1)
        .sub(value.z.mul(lambda))
        .mul(float(1).sub(value.w.mul(lambda)))
        .sub(folded.x.mul(folded.x).mul(lambda.mul(lambda)))
      const spread = this.cascadeSpreads.element(cascade).mul(lambda)
      const threshold = float(1).add(spread.mul(this.breakingScore))
      const edge = spread.mul(0.25).add(1e-4)
      const breaking = float(1).sub(smoothstep(threshold.sub(edge), threshold.add(edge), jacobian))
      const foam = max(this.foam.element(index).mul(this.foamKept), breaking)
      this.foam.element(index).assign(foam)
      storageTexture(this.foamTexture, texel, vec4(foam, folded.x, 0, 1)).depth(cascade).toStack()
    }

    const multiply = (twiddle: Node<'vec2'>, value: Node<'vec2'>): Node<'vec2'> =>
      vec2(twiddle.x.mul(value.x).sub(twiddle.y.mul(value.y)), twiddle.x.mul(value.y).add(twiddle.y.mul(value.x))) as unknown as Node<'vec2'>
    const integerArithmetic: IndexArithmetic<Node<'int'>> = {
      add: (value, other) => value.add(other) as unknown as Node<'int'>,
      multiply: (value, factor) => value.mul(factor) as unknown as Node<'int'>,
      divide: (value, divisor) => value.div(divisor) as unknown as Node<'int'>,
      modulo: (value, divisor) => value.mod(divisor) as unknown as Node<'int'>,
    }

    // One dispatch per direction: each workgroup transforms one line (a row, then a column) of one cascade in its own
    // memory, its `size / 4` invocations taking four elements each through two radix-2 stages at once (one alone first
    // when log2(size) is odd), one barrier per pair of stages. The row pass advances the spectrum as it reads it, the
    // column pass writes the textures and the foam from what its last stage leaves in registers. Two lanes of `size`
    // vec4 each: 8 KiB at 256, 16 KiB (WebGPU's floor) at 512.
    const transform = (horizontal: boolean): ComputeNode =>
      Fn(() => {
        const index = instanceIndex.toInt()
        const invocation = index.mod(quarter) as unknown as Node<'int'>
        const line = index.div(quarter)
        const cascade = line.div(size) as unknown as Node<'int'>
        const base = cascade.mul(cells)
        const across = line.mod(size) as unknown as Node<'int'>
        const element = (along: Node<'int'>): Node<'int'> =>
          (horizontal ? base.add(across.mul(size)).add(along) : base.add(along.mul(size)).add(across)) as unknown as Node<'int'>
        const load = (along: Node<'int'>): Lanes => {
          if (horizontal) return advance(element(along).toVar() as unknown as Node<'int'>)
          const at = element(along)
          return [surface.element(at).toVar() as unknown as Node<'vec4'>, fold.element(at).toVar() as unknown as Node<'vec4'>]
        }
        // The types leave out `element`, which the node has.
        const surfaceLane = workgroupArray('vec4', size) as unknown as WorkgroupLane
        const foldLane = workgroupArray('vec4', size) as unknown as WorkgroupLane
        let values: Lanes[] = []
        let positions: Node<'int'>[] = []
        stages.forEach((stage, stageIndex) => {
          const indices = fourierStageIndices(stage, size, invocation, integerArithmetic)
          positions = indices.elements.map(position => position.toVar() as unknown as Node<'int'>)
          // The first stage reads its inputs in bit-reversed order, straight from the buffers; the others what the
          // previous stage left in workgroup memory.
          values =
            stageIndex === 0
              ? positions.map(position => load(bitReversed(position, size, integerArithmetic)))
              : positions.map(position => [surfaceLane.element(position).toVar() as unknown as Node<'vec4'>, foldLane.element(position).toVar() as unknown as Node<'vec4'>])
          const twiddleValues = indices.twiddles.map(twiddle => (twiddle === 0 ? null : (twiddleTable.element(typeof twiddle === 'number' ? int(twiddle) : twiddle).toVar() as unknown as Node<'vec2'>)))
          for (const step of FOURIER_STAGE_STEPS[stage.radix]) {
            const next = values.slice()
            for (const [top, bottom, twiddleIndex] of step) {
              const twiddle = twiddleValues[twiddleIndex]!
              const [a, aFold] = values[top]!
              const [b, bFold] = values[bottom]!
              const product = (value: Node<'vec4'>): Node<'vec4'> =>
                (twiddle === null
                  ? value
                  : vec4(multiply(twiddle, value.xy as unknown as Node<'vec2'>), multiply(twiddle, value.zw as unknown as Node<'vec2'>)).toVar()) as unknown as Node<'vec4'>
              const product0 = product(b)
              const product1 = product(bFold)
              next[top] = [a.add(product0).toVar() as unknown as Node<'vec4'>, aFold.add(product1).toVar() as unknown as Node<'vec4'>]
              next[bottom] = [a.sub(product0).toVar() as unknown as Node<'vec4'>, aFold.sub(product1).toVar() as unknown as Node<'vec4'>]
            }
            values = next
          }
          if (stageIndex === stages.length - 1) return
          // Each invocation writes back the elements it read, so one barrier keeps the stages apart.
          positions.forEach((position, slot) => {
            surfaceLane.element(position).assign(values[slot]![0])
            foldLane.element(position).assign(values[slot]![1])
          })
          workgroupBarrier()
        })
        positions.forEach((position, slot) => {
          const at = element(position)
          if (horizontal) {
            surface.element(at).assign(values[slot]![0])
            fold.element(at).assign(values[slot]![1])
          } else {
            resolve(at.toVar() as unknown as Node<'int'>, cascade, across, position, values[slot]!)
          }
        })
      })().compute(count / 4, [quarter])

    this.kernels = [transform(true), transform(false)]
    this.buffers = [this.spectrum, this.waves, surface, fold, twiddleTable, this.cascadeSpreads, this.foam]
  }

  /** Advances the waves to `timeSeconds` on the GPU, uploading the spectrum first if the sea state changed. */
  update(renderer: WebGPURenderer, timeSeconds: number): void {
    if (this.uploadedVersion !== this.field.seaStateVersion) {
      this.field.writeSpectrum(this.spectrum.value.array as Float32Array, this.waves.value.array as Float32Array)
      this.spectrum.value.needsUpdate = true
      this.waves.value.needsUpdate = true
      const spreads = this.cascadeSpreads.value.array as Float32Array
      this.field.cascades.forEach((cascade, index) => {
        spreads[index] = Math.sqrt(cascade.meanSquareSlope)
      })
      this.cascadeSpreads.value.needsUpdate = true
      this.uploadedVersion = this.field.seaStateVersion
    }
    this.periodShare.value = (timeSeconds % WAVE_REPEAT_PERIOD_SECONDS) / WAVE_REPEAT_PERIOD_SECONDS
    this.foamKept.value = foamKept(this.lastTimeSeconds === null ? null : timeSeconds - this.lastTimeSeconds)
    this.lastTimeSeconds = timeSeconds
    // One compute pass, one submit: each dispatch sees what the previous one wrote.
    void renderer.compute(this.kernels)
  }

  /** The compute nodes of one simulation step, as dispatched together: for GPU timings. */
  get computeNodes(): readonly ComputeNode[] {
    return this.kernels
  }

  dispose(): void {
    for (const kernel of this.kernels) kernel.dispose()
    for (const buffer of this.buffers) buffer.value.dispose()
    this.surfaceTexture.dispose()
    this.foldTexture.dispose()
    this.foamTexture.dispose()
  }
}

/** The two lanes of complex values of one cell, as two vec4. */
type Lanes = [surface: Node<'vec4'>, fold: Node<'vec4'>]

/** A workgroup array of vec4, by element. */
interface WorkgroupLane {
  element(index: Node): Node<'vec4'>
}

/**
 * What the foam keeps of itself over `deltaSeconds` of the waves' clock: exp(-Δt / lifetime). None on the first frame or
 * when the clock jumps back (the foam then is not this sea's); a jump forward of more than a second counts as one.
 */
export function foamKept(deltaSeconds: number | null): number {
  if (deltaSeconds === null || !(deltaSeconds >= 0)) return 0
  return Math.exp(-Math.min(deltaSeconds, 1) / WAVE_FOAM_LIFETIME_SECONDS)
}

function createStorageTexture(size: number, layers: number): StorageArrayTexture {
  const texture = new StorageArrayTexture(size, size, layers)
  texture.type = HalfFloatType
  texture.wrapS = RepeatWrapping
  texture.wrapT = RepeatWrapping
  texture.minFilter = LinearFilter
  texture.magFilter = LinearFilter
  texture.generateMipmaps = false
  return texture
}

/** One stage of the GPU's inverse FFT: two radix-2 stages at once (radix 4), or one, of butterflies `half` apart. */
export interface FourierStage {
  readonly radix: 2 | 4
  /** How far apart the elements of the (first) radix-2 butterflies are. */
  readonly half: number
}

/**
 * The stages of an inverse FFT of `size` on the GPU, a power of two of at least 4: radix 4 (two radix-2 stages per
 * workgroup barrier), with one radix-2 stage first when log2(size) is odd.
 */
export function createFourierStages(size: number): FourierStage[] {
  const bits = Math.log2(size)
  if (!Number.isInteger(bits) || size < 4) throw new Error(`createFourierStages: the size must be a power of two of at least 4, got ${size}.`)
  const stages: FourierStage[] = []
  let half = 1
  if (bits % 2 === 1) {
    stages.push({ radix: 2, half })
    half *= 2
  }
  for (; half < size; half *= 4) stages.push({ radix: 4, half })
  return stages
}

/**
 * The butterflies of each step of a stage, over the four elements an invocation holds (`fourierStageIndices`):
 * `[top, bottom, twiddle]` makes top + w · bottom and top - w · bottom of the twiddle w at that slot.
 */
export const FOURIER_STAGE_STEPS: Readonly<Record<2 | 4, ReadonlyArray<ReadonlyArray<readonly [number, number, number]>>>> = {
  2: [
    [
      [0, 1, 0],
      [2, 3, 1],
    ],
  ],
  4: [
    [
      [0, 1, 0],
      [2, 3, 0],
    ],
    [
      [0, 2, 1],
      [1, 3, 2],
    ],
  ],
}

/** Integer arithmetic on a value of type T: numbers on the CPU, shader nodes on the GPU. */
export interface IndexArithmetic<T> {
  add(value: T, other: number | T): T
  multiply(value: T, factor: number): T
  /** Integer division, rounding down (the values are never negative). */
  divide(value: T, divisor: number): T
  modulo(value: T, divisor: number): T
}

/**
 * What invocation `invocation` (of `size / 4` per line) of a stage reads and writes: four element positions, and the
 * twiddles of `FOURIER_STAGE_STEPS` as indices into e^(+2πi j / size), j below size / 2 (0, the number, is 1). The
 * invocations of a stage share out every position once, and those of the last stage are invocation + k · size / 4.
 */
export function fourierStageIndices<T>(stage: FourierStage, size: number, invocation: T, arithmetic: IndexArithmetic<T>): { elements: T[]; twiddles: Array<T | number> } {
  const { half } = stage
  const { add, multiply, modulo } = arithmetic
  // The pair's or group's place in its block: none when the butterflies are adjacent.
  const place = (group: T): T | null => (half === 1 ? null : modulo(group, half))
  const twiddle = (offset: T | null, extra: number, span: number): T | number => (offset === null ? extra * (size / span) : multiply(add(offset, extra), size / span))
  if (stage.radix === 2) {
    // Two pairs, `size / 4` apart: the first element of pair t is 2t - (t mod half).
    const pairs = [invocation, add(invocation, size / 4)]
    const elements: T[] = []
    const twiddles: Array<T | number> = []
    for (const pair of pairs) {
      const offset = place(pair)
      const first = offset === null ? multiply(pair, 2) : add(multiply(pair, 2), multiply(offset, -1))
      elements.push(first, add(first, half))
      twiddles.push(twiddle(offset, 0, half * 2))
    }
    return { elements, twiddles }
  }
  // Four elements `half` apart, from 4g - 3 (g mod half): stage half pairs (0, 1) and (2, 3), stage 2 half (0, 2), (1, 3).
  const offset = place(invocation)
  const first = offset === null ? multiply(invocation, 4) : add(multiply(invocation, 4), multiply(offset, -3))
  return {
    elements: [first, add(first, half), add(first, half * 2), add(first, half * 3)],
    twiddles: [twiddle(offset, 0, half * 2), twiddle(offset, 0, half * 4), twiddle(offset, half, half * 4)],
  }
}

/** `position` with its log2(size) bits reversed, from the arithmetic alone. */
export function bitReversed<T>(position: T, size: number, arithmetic: IndexArithmetic<T>): T {
  const bits = Math.log2(size)
  let reversed: T | null = null
  for (let bit = 0; bit < bits; bit++) {
    const value = arithmetic.multiply(arithmetic.modulo(arithmetic.divide(position, 2 ** bit), 2), 2 ** (bits - 1 - bit))
    reversed = reversed === null ? value : arithmetic.add(reversed, value)
  }
  return reversed!
}
