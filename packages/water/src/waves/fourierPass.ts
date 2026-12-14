import { Fn, instancedArray, instanceIndex, int, vec2, vec4, workgroupArray, workgroupBarrier } from 'three/tsl'
import type { ComputeNode, Node, StorageBufferNode } from 'three/webgpu'

import { createFourierPlan } from './fft.js'

/** One line of a `fourierPass`: which grid (layer) and which row or column of it, and where its elements lie in a buffer. */
export interface FourierLine {
  /** The grid, for a pass over several stacked ones (the wave cascades). */
  layer: Node<'int'>
  /** The row (horizontal pass) or column (vertical pass) of the grid. */
  across: Node<'int'>
  /** The element `along` the line in a buffer of the layers' grids laid out row after row. */
  element(along: Node<'int'>): Node<'int'>
}

/** What `fourierPass` takes: the size and layout of the grids, and how it reads and writes their elements. */
export interface FourierPassOptions {
  /** Elements a line, a power of two of at least 4. */
  size: number
  /** Grids transformed at once. Default: 1. */
  layers?: number
  /** Rows (true) or columns (false). */
  horizontal: boolean
  /** The twiddles of `size` (`createFourierTwiddles`), shared by the passes of a size. */
  twiddles: StorageBufferNode<'vec2'>
  /** How many vec4 lanes (two complex values each) every element carries. */
  lanes: number
  /** The lanes of the element `along` the line, read where the transform starts. */
  load(along: Node<'int'>, line: FourierLine): Node<'vec4'>[]
  /** Where the transform ends: the lanes of the element at `position` along the line. */
  store(position: Node<'int'>, values: Node<'vec4'>[], line: FourierLine): void
}

/**
 * e^(+2πi j / size) for j below size / 2, as a storage buffer for `fourierPass`.
 * @example
 * import { createFourierTwiddles } from '@earthkit/water/nodes'
 *
 * // One buffer per grid size, shared by every pass of that size.
 * const twiddles = createFourierTwiddles(256)
 */
export const createFourierTwiddles = (size: number): StorageBufferNode<'vec2'> => {
  return instancedArray(Float32Array.from(createFourierPlan(size).twiddles), 'vec2')
}

/**
 * One direction of an inverse FFT on the GPU (`x[n] = Σ_k X[k] e^(+2πi k n / N)`, unnormalised, as `fft.ts`): each
 * workgroup transforms one line (a row or a column) of one layer in its own memory, its `size / 4` invocations taking
 * four elements each through two radix-2 stages at once (one alone first when log2(size) is odd), one barrier per pair
 * of stages. The first stage reads in bit-reversed order through `load`, the last hands what it leaves in registers to
 * `store`. A forward transform is the inverse one of the conjugate, conjugated: `load` and `store` conjugate.
 * @example
 * import { createFourierTwiddles, fourierPass } from '@earthkit/water/nodes'
 * import { instancedArray } from 'three/tsl'
 * import type { Node } from 'three/webgpu'
 *
 * const size = 256
 * const grid = instancedArray(size * size, 'vec4')
 * // An in-place transform of every row of one grid of complex values.
 * const rows = fourierPass({
 *   size,
 *   horizontal: true,
 *   twiddles: createFourierTwiddles(size),
 *   lanes: 1,
 *   load: (along, line) => [grid.element(line.element(along)) as unknown as Node<'vec4'>],
 *   store: (position, values, line) => {
 *     grid.element(line.element(position)).assign(values[0]!)
 *   },
 * })
 */
export const fourierPass = ({ size, layers = 1, horizontal, twiddles, lanes, load, store }: FourierPassOptions): ComputeNode => {
  const stages = createFourierStages(size)
  const quarter = size / 4
  const cells = size * size

  return Fn(() => {
    const index = instanceIndex.toInt()
    const invocation = index.mod(quarter) as unknown as Node<'int'>
    const lineIndex = index.div(quarter)
    const layer = lineIndex.div(size) as unknown as Node<'int'>
    const base = layer.mul(cells)
    const across = lineIndex.mod(size) as unknown as Node<'int'>
    const line: FourierLine = {
      layer,
      across,
      element: along => (horizontal ? base.add(across.mul(size)).add(along) : base.add(along.mul(size)).add(across)) as unknown as Node<'int'>,
    }
    // The types leave out `element`, which the node has.
    const memory = Array.from({ length: lanes }, () => workgroupArray('vec4', size) as unknown as WorkgroupLane)
    let values: Node<'vec4'>[][] = []
    let positions: Node<'int'>[] = []

    stages.forEach((stage, stageIndex) => {
      const indices = fourierStageIndices(stage, size, invocation, integerArithmetic)

      positions = indices.elements.map(position => position.toVar() as unknown as Node<'int'>)
      values =
        stageIndex === 0
          ? positions.map(position => load(bitReversed(position, size, integerArithmetic), line).map(value => value.toVar() as unknown as Node<'vec4'>))
          : positions.map(position => memory.map(lane => lane.element(position).toVar() as unknown as Node<'vec4'>))
      const twiddleValues = indices.twiddles.map(twiddle =>
        twiddle === 0 ? null : (twiddles.element(typeof twiddle === 'number' ? int(twiddle) : twiddle).toVar() as unknown as Node<'vec2'>),
      )

      for (const step of FOURIER_STAGE_STEPS[stage.radix]) {
        const next = values.slice()

        for (const [top, bottom, twiddleIndex] of step) {
          const twiddle = twiddleValues[twiddleIndex]!
          const product = (value: Node<'vec4'>): Node<'vec4'> =>
            (twiddle === null
              ? value
              : vec4(
                  multiply(twiddle, value.xy as unknown as Node<'vec2'>),
                  multiply(twiddle, value.zw as unknown as Node<'vec2'>),
                ).toVar()) as unknown as Node<'vec4'>
          const products = values[bottom]!.map(value => product(value))

          next[top] = values[top]!.map((value, lane) => value.add(products[lane]!).toVar() as unknown as Node<'vec4'>)
          next[bottom] = values[top]!.map((value, lane) => value.sub(products[lane]!).toVar() as unknown as Node<'vec4'>)
        }

        values = next
      }

      if (stageIndex === stages.length - 1) return

      // Each invocation writes back the elements it read, so one barrier keeps the stages apart.
      positions.forEach((position, slot) => {
        memory.forEach((lane, laneIndex) => lane.element(position).assign(values[slot]![laneIndex]!))
      })
      workgroupBarrier()
    })
    positions.forEach((position, slot) => store(position, values[slot]!, line))
  })().compute((cells * layers) / 4, [quarter])
}

/** A workgroup array of vec4, by element. */
interface WorkgroupLane {
  element(index: Node): Node<'vec4'>
}

const multiply = (twiddle: Node<'vec2'>, value: Node<'vec2'>): Node<'vec2'> =>
  vec2(twiddle.x.mul(value.x).sub(twiddle.y.mul(value.y)), twiddle.x.mul(value.y).add(twiddle.y.mul(value.x))) as unknown as Node<'vec2'>

const integerArithmetic: IndexArithmetic<Node<'int'>> = {
  add: (value, other) => value.add(other) as unknown as Node<'int'>,
  multiply: (value, factor) => value.mul(factor) as unknown as Node<'int'>,
  divide: (value, divisor) => value.div(divisor) as unknown as Node<'int'>,
  modulo: (value, divisor) => value.mod(divisor) as unknown as Node<'int'>,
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
 * @example
 * import { createFourierStages } from '@earthkit/water/nodes'
 *
 * // 256 takes four radix-4 stages; 512 one radix-2 stage first.
 * const stages = createFourierStages(256)
 */
export const createFourierStages = (size: number): FourierStage[] => {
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

/** Integer arithmetic on a value of type `Value`: numbers on the CPU, shader nodes on the GPU. */
export interface IndexArithmetic<Value> {
  add(value: Value, other: number | Value): Value
  multiply(value: Value, factor: number): Value
  /** Integer division, rounding down (the values are never negative). */
  divide(value: Value, divisor: number): Value
  modulo(value: Value, divisor: number): Value
}

/**
 * What invocation `invocation` (of `size / 4` per line) of a stage reads and writes: four element positions, and the
 * twiddles of `FOURIER_STAGE_STEPS` as indices into e^(+2πi j / size), j below size / 2 (0, the number, is 1). The
 * invocations of a stage share out every position once, and those of the last stage are invocation + k · size / 4.
 * @example
 * import { createFourierStages, fourierStageIndices, type IndexArithmetic } from '@earthkit/water/nodes'
 *
 * const numbers: IndexArithmetic<number> = {
 *   add: (value, other) => value + other,
 *   multiply: (value, factor) => value * factor,
 *   divide: (value, divisor) => Math.floor(value / divisor),
 *   modulo: (value, divisor) => value % divisor,
 * }
 * // The four elements and three twiddles that invocation 5 handles in the first stage.
 * const { elements, twiddles } = fourierStageIndices(createFourierStages(256)[0]!, 256, 5, numbers)
 */
export const fourierStageIndices = <Value>(
  stage: FourierStage,
  size: number,
  invocation: Value,
  arithmetic: IndexArithmetic<Value>,
): { elements: Value[]; twiddles: Array<Value | number> } => {
  const { half } = stage
  const { add, multiply, modulo } = arithmetic
  // The pair's or group's place in its block: none when the butterflies are adjacent.
  const place = (group: Value): Value | null => (half === 1 ? null : modulo(group, half))
  const twiddle = (offset: Value | null, extra: number, span: number): Value | number =>
    offset === null ? extra * (size / span) : multiply(add(offset, extra), size / span)

  if (stage.radix === 2) {
    // Two pairs, `size / 4` apart: the first element of pair t is 2t - (t mod half).
    const pairs = [invocation, add(invocation, size / 4)]
    const elements: Value[] = []
    const twiddles: Array<Value | number> = []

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

/**
 * `position` with its log2(size) bits reversed, from the arithmetic alone.
 * @example
 * import { bitReversed, type IndexArithmetic } from '@earthkit/water/nodes'
 *
 * const numbers: IndexArithmetic<number> = {
 *   add: (value, other) => value + other,
 *   multiply: (value, factor) => value * factor,
 *   divide: (value, divisor) => Math.floor(value / divisor),
 *   modulo: (value, divisor) => value % divisor,
 * }
 * // Of 8 elements, position 1 (001) goes to 4 (100).
 * const position = bitReversed(1, 8, numbers)
 */
export const bitReversed = <Value>(position: Value, size: number, arithmetic: IndexArithmetic<Value>): Value => {
  const bits = Math.log2(size)
  let reversed: Value | null = null

  for (let bit = 0; bit < bits; bit++) {
    const value = arithmetic.multiply(arithmetic.modulo(arithmetic.divide(position, 2 ** bit), 2), 2 ** (bits - 1 - bit))

    reversed = reversed === null ? value : arithmetic.add(reversed, value)
  }

  return reversed!
}
