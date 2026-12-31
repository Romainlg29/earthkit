import { ClampToEdgeWrapping, HalfFloatType, LinearFilter } from 'three'
import { cos, exp, float, instancedArray, int, ivec2, Loop, max, min, select, sin, smoothstep, sqrt, storageTexture, vec2, vec4 } from 'three/tsl'
import { StorageTexture, type ComputeNode, type Node, type StorageBufferNode, type UniformNode } from 'three/webgpu'

import { gpuArray } from './gpuArray.js'
import { createFourierTwiddles, fourierPass } from './fourierPass.js'
import {
  interactionStepCoefficients,
  pressureWeight,
  shortWaveKept,
  spongeKept,
  WAVE_INTERACTION_BREAKING_SLOPES,
  type InteractionArithmetic,
} from './interaction.js'

/**
 * `WaveInteraction`'s GPU resources: the texture its waves are read from, the step's four kernels, the buffers to free,
 * and the pressures' buffer.
 *
 * @internal
 */
export interface InteractionResources {
  texture: StorageTexture
  kernels: ComputeNode[]
  buffers: ReadonlyArray<{ readonly value: { dispose(): void } }>
  pressures: StorageBufferNode<'vec4'>
}

/** The square's texture and the step's buffers. */
interface InteractionBuffers {
  result: StorageTexture
  state: StorageBufferNode<'vec4'>
  lanes: StorageBufferNode<'vec4'>
  spectrum: StorageBufferNode<'vec4'>
  foam: StorageBufferNode<'float'>
  pressures: StorageBufferNode<'vec4'>
  twiddles: ReturnType<typeof createFourierTwiddles>
}

/**
 * What one step reads, from `WaveInteraction`: the square's texels and side, the pressures' data, and the step's uniforms.
 *
 * @internal
 */
export interface InteractionStepInputs {
  size: number
  lengthMeters: number
  pressureData: Float32Array
  stepSeconds: UniformNode<'float', number>
  keep: UniformNode<'float', number>
  shiftColumns: UniformNode<'int', number>
  shiftRows: UniformNode<'int', number>
  pressureCount: UniformNode<'int', number>
  foamKept: UniformNode<'float', number>
}

/**
 * The square's texture, buffers and the step's four dispatches of the wind waves' own transform (`fourierPass`).
 *
 * @internal
 */
export const createInteractionResources = (inputs: InteractionStepInputs): InteractionResources => {
  const { size, pressureData } = inputs
  const cells = size * size
  const result = new StorageTexture(size, size)

  result.type = HalfFloatType
  result.minFilter = LinearFilter
  result.magFilter = LinearFilter
  result.wrapS = ClampToEdgeWrapping
  result.wrapT = ClampToEdgeWrapping
  result.generateMipmaps = false
  result.name = 'WaveInteraction'
  // Height, potential, foam per texel; between the passes, the lanes; the foam carried to the last pass.
  const buffers: InteractionBuffers = {
    result,
    state: gpuArray(cells, 'vec4'),
    lanes: gpuArray(cells, 'vec4'),
    spectrum: gpuArray(cells, 'vec4'),
    foam: gpuArray(cells, 'float'),
    // The buffer holds `pressureData` itself: what `writePressures` wrote before it existed is this step's.
    pressures: instancedArray(pressureData, 'vec4'),
    twiddles: createFourierTwiddles(size),
  }
  const { state, lanes, spectrum, foam, pressures, twiddles } = buffers

  return {
    texture: result,
    kernels: [
      createForwardRows(inputs, buffers),
      createForwardColumns(inputs, buffers),
      createInverseRows(inputs, buffers),
      createInverseColumns(inputs, buffers),
    ],
    buffers: [state, lanes, spectrum, foam, pressures, twiddles],
    pressures,
  }
}

/** The first dispatch: rows forward, from the scrolled, sponged and pressed state. */
const createForwardRows = (inputs: InteractionStepInputs, buffers: InteractionBuffers): ComputeNode => {
  const { size, lengthMeters } = inputs
  const { state, lanes, foam, pressures, twiddles } = buffers
  const texel = lengthMeters / size
  const step = inputs.stepSeconds as unknown as Node<'float'>
  const last = size - 1

  // Forward rows: each texel's state from where the square scrolled it from (still water past the old edge), the sponge
  // and the pressures applied; the foam set aside for the last pass. Transformed as the conjugate of h + iφ.
  return fourierPass({
    size,
    horizontal: true,
    twiddles,
    lanes: 1,
    load: (column, line) => {
      const row = line.across
      const sourceColumn = column.add(inputs.shiftColumns).toVar()
      const sourceRow = row.add(inputs.shiftRows).toVar()
      const inside = sourceColumn.greaterThanEqual(0).and(sourceColumn.lessThan(size)).and(sourceRow.greaterThanEqual(0)).and(sourceRow.lessThan(size))
      const clampIndex = (value: Node<'int'>) => select(value.lessThan(0), int(0), select(value.greaterThan(last), int(last), value)) as unknown as Node<'int'>
      const source = state.element(
        clampIndex(sourceRow as unknown as Node<'int'>)
          .mul(size)
          .add(clampIndex(sourceColumn as unknown as Node<'int'>)),
      )
      const previous = select(inside, source, vec4(0)).mul(inputs.keep).toVar()
      const x = float(column).add(0.5).mul(texel)
      const y = float(row).add(0.5).mul(texel)
      const forcing = vec2(0).toVar()

      Loop({ start: int(0), end: inputs.pressureCount, type: 'int', condition: '<' }, ({ i }: { i: Node<'int'> }) => {
        const placement = pressures.element(i.mul(2))
        const shape = pressures.element(i.mul(2).add(1))
        const dx = x.sub(placement.x)
        const dy = y.sub(placement.y)
        const along = dx.mul(placement.z).add(dy.mul(placement.w))
        const across = dx.mul(placement.w).sub(dy.mul(placement.z))
        const extent = { halfLengthMeters: shape.x as Node<'float'>, halfWidthMeters: shape.y as Node<'float'> }
        const weight = pressureWeight(along as Node<'float'>, across as Node<'float'>, extent, nodeArithmetic)

        forcing.addAssign(shape.zw.mul(weight))
      })
      const distance = min(min(float(column), float(row)), min(float(last).sub(float(column)), float(last).sub(float(row)))).add(0.5)
      const kept = spongeKept(distance as Node<'float'>, size, step, nodeArithmetic)
      const height = previous.x.mul(kept)
      const potential = previous.y.sub(forcing.x).mul(kept)

      foam.element(line.element(column)).assign(min(previous.z.mul(inputs.foamKept).add(forcing.y), 1).mul(kept))

      return [vec4(height, potential.negate(), 0, 0) as unknown as Node<'vec4'>]
    },
    store: (position, [value], line) => {
      lanes.element(line.element(position)).assign(value!)
    },
  })
}

/** The second dispatch: columns forward, into the spectrum. */
const createForwardColumns = (inputs: InteractionStepInputs, buffers: InteractionBuffers): ComputeNode => {
  const { size } = inputs
  const { lanes, spectrum, twiddles } = buffers

  // Forward columns: Z, the transform of h + iφ, conjugated back.
  return fourierPass({
    size,
    horizontal: false,
    twiddles,
    lanes: 1,
    load: (along, line) => [lanes.element(line.element(along)) as unknown as Node<'vec4'>],
    store: (position, [value], line) => {
      spectrum.element(line.element(position)).assign(vec4(value!.x, value!.y.negate(), 0, 0))
    },
  })
}

/** The third dispatch: the step per wavenumber, then rows back. */
const createInverseRows = (inputs: InteractionStepInputs, buffers: InteractionBuffers): ComputeNode => {
  const { size, lengthMeters } = inputs
  const { lanes, spectrum, twiddles } = buffers
  const cells = size * size
  const step = inputs.stepSeconds as unknown as Node<'float'>
  const last = size - 1

  // Back by rows: per wavenumber, H and Φ split from Z and its mirror, stepped, packed as H' + iΦ' with the slopes'
  // transform (i kx H' + i · i ky H') beside it.
  const wavenumberStep = (2 * Math.PI) / lengthMeters
  const signed = (index: Node<'int'>): Node<'float'> =>
    float(select(index.lessThan(size / 2), index, index.sub(size))).mul(wavenumberStep) as unknown as Node<'float'>

  return fourierPass({
    size,
    horizontal: true,
    twiddles,
    lanes: 1,
    load: (column, line) => {
      const row = line.across
      const z = spectrum.element(row.mul(size).add(column)).xy.toVar()
      const mirror = spectrum.element(int(size).sub(row).bitAnd(last).mul(size).add(int(size).sub(column).bitAnd(last))).xy.toVar()
      const normalisation = 1 / cells
      const height = vec2(z.x.add(mirror.x), z.y.sub(mirror.y))
        .mul(0.5 * normalisation)
        .toVar()
      const potential = vec2(z.y.add(mirror.y), z.x.sub(mirror.x).negate())
        .mul(0.5 * normalisation)
        .toVar()
      const kx = signed(column)
      const ky = signed(row)
      const k = sqrt(kx.mul(kx).add(ky.mul(ky)))
      const { cosine, heightFromPotential, potentialFromHeight } = interactionStepCoefficients(k as Node<'float'>, step, nodeArithmetic)
      const kept = shortWaveKept(k as Node<'float'>, (size / 2) * wavenumberStep, step, nodeArithmetic)
      const nextHeight = height.mul(cosine).add(potential.mul(heightFromPotential)).mul(kept).toVar()
      const nextPotential = potential.mul(cosine).sub(height.mul(potentialFromHeight)).mul(kept).toVar()
      // No mean level, and no slope from the Nyquist rows (their derivative is not real).
      const zero = k.lessThan(1e-6)
      const slopeX = select(column.equal(size / 2), float(0), kx)
      const slopeY = select(row.equal(size / 2), float(0), ky)
      const packed = vec2(nextHeight.x.sub(nextPotential.y), nextHeight.y.add(nextPotential.x))
      const slopes = vec2(slopeX.mul(nextHeight.y).add(slopeY.mul(nextHeight.x)).negate(), slopeX.mul(nextHeight.x).sub(slopeY.mul(nextHeight.y)))

      return [select(zero, vec4(0), vec4(packed, slopes)) as unknown as Node<'vec4'>]
    },
    store: (position, [value], line) => {
      lanes.element(line.element(position)).assign(value!)
    },
  })
}

/** The last dispatch: columns back, into the state and the texture. */
const createInverseColumns = (inputs: InteractionStepInputs, buffers: InteractionBuffers): ComputeNode => {
  const { size } = inputs
  const { state, lanes, foam, twiddles, result } = buffers

  // Back by columns: h, φ and the slopes in space; the foam where the waves break; the state and the texture.
  const [breakStart, breakEnd] = WAVE_INTERACTION_BREAKING_SLOPES

  return fourierPass({
    size,
    horizontal: false,
    twiddles,
    lanes: 1,
    load: (along, line) => [lanes.element(line.element(along)) as unknown as Node<'vec4'>],
    store: (row, [value], line) => {
      const at = line.element(row)
      const breaking = smoothstep(breakStart, breakEnd, value!.zw.length())
      const foamHere = max(foam.element(at), breaking)

      state.element(at).assign(vec4(value!.x, value!.y, foamHere, 0))
      storageTexture(result, ivec2(line.across, row), vec4(value!.x, value!.z, value!.w, foamHere)).toStack()
    },
  })
}

/** `InteractionArithmetic` on float nodes. */
const nodeArithmetic: InteractionArithmetic<Node<'float'>> = {
  constant: value => float(value) as unknown as Node<'float'>,
  add: (value, other) => value.add(other) as unknown as Node<'float'>,
  subtract: (value, other) => value.sub(other) as unknown as Node<'float'>,
  multiply: (value, other) => value.mul(other) as unknown as Node<'float'>,
  divide: (value, other) => value.div(other) as unknown as Node<'float'>,
  squareRoot: value => sqrt(value) as unknown as Node<'float'>,
  sine: value => sin(value) as unknown as Node<'float'>,
  cosine: value => cos(value) as unknown as Node<'float'>,
  exponential: value => exp(value) as unknown as Node<'float'>,
  maximum: (value, other) => max(value, other) as unknown as Node<'float'>,
  minimum: (value, other) => min(value, other) as unknown as Node<'float'>,
}
