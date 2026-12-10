import { HalfFloatType, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, Vector2 } from 'three'
import { cos, float, floor, fract, Fn, instancedArray, instanceIndex, int, ivec2, max, sin, smoothstep, storageTexture, uniform, vec2, vec4 } from 'three/tsl'
import { StorageArrayTexture, type ComputeNode, type Node, type StorageBufferNode, type WebGPURenderer } from 'three/webgpu'

import { createFourierTwiddles, fourierPass } from './fourierPass.js'
import { waveMipLevelCount, waveMipLevelSize } from './slopeFiltering.js'
import {
  foamDiffusionWeight,
  foamResampledDiffusionWeight,
  foamTraceFraction,
  foamGatherWeights,
  foamStepSeconds,
  WAVE_BUBBLE_LIFETIME_SECONDS,
  WAVE_BUBBLE_SPREAD_SHARE,
  WAVE_CHOPPINESS,
  WAVE_FOAM_LIFETIME_SECONDS,
  WAVE_FOAM_SPREAD_SHARE,
  type FoamArithmetic,
} from './foam.js'
import { WAVE_REPEAT_PERIOD_SECONDS, type WaveField } from './WaveField.js'

/**
 * The wave field's per-frame work moved to the GPU (WebGPU compute): the spectrum advanced in time and four real fields
 * transformed by inverse FFTs, for every cascade at once, in 2 dispatches (then one small one per mip level). Besides
 * the slopes it transforms what the CPU path cannot afford: the derivatives of the waves' horizontal displacement
 * (Tessendorf's choppy waves), whose Jacobian shows where the sea folds over and breaks, and the height. The spectrum itself still comes from `WaveField`.
 *
 * The transform is the CPU's (`fft.ts`), radix 2 with the bit reversal folded into the first stage's reads, its stages
 * taken two at a time (`createFourierStages`). Each direction is one dispatch whose workgroups transform a line each in
 * workgroup memory: the row pass advances the spectrum as it reads it, the column pass writes the textures and the foam
 * as it finishes, so the only buffers between them are the row pass's output.
 *
 * The foam is carried from frame to frame, semi-Lagrangian (Stam 1999): each texel gathers the previous frame's foam
 * where the surface drift brought its water from, blurred a little as the bubbles spread, then fades it and adds what
 * breaks now. The texture coordinates already follow the water's orbits (fragments sample where a point lay before the
 * choppy displacement moved it), so the drift is all that moves it across the grid. The previous frame's foam is the
 * other half of a ping-pong buffer, as gathering neighbours from the half being written would race.
 *
 * The surface and foam textures carry mip chains, built after the transform by one small dispatch a level (each texel
 * the mean of the 2 × 2 above it, every cascade at once), with the square of the slopes in the foam texture's w: a
 * fragment far away reads the slopes' mean and their mean square at the level of its footprint, and the difference is
 * the slope variance inside the pixel (LEAN mapping, `slopeFiltering.ts`).
 * @example
 * import { Water } from '@earthkit/water'
 *
 * const water = new Water({ preset: 'open-ocean', waves: true })
 * earth.addPlugin(water)
 *
 * // The GPU simulation exists once a WebGPU renderer has run the sea's update.
 * const compute = water.waveSurface.compute
 * const slopeTexture = compute?.surfaceTexture
 */
export class WaveComputeField {
  /**
   * Per cascade (one layer each): slopes east and north, then ∂Dx/∂x and ∂Dy/∂y of the displacement per unit
   * choppiness. Mipmapped, each level the mean of the one above.
   */
  readonly surfaceTexture: StorageArrayTexture
  /**
   * Per cascade: ∂Dx/∂y (= ∂Dy/∂x) of the displacement per unit choppiness, the height in metres, then the displacement D
   * itself east and north, metres per unit choppiness (the surface moves by -λ D).
   */
  readonly foldTexture: StorageArrayTexture
  /**
   * Per cascade: the foam the cascade's breaking crests left, 0 to 1, in x; ∂Dx/∂y again in y, so a fragment reads
   * what it needs of a cascade from two textures (this and `surfaceTexture`), the vertices theirs from `foldTexture`;
   * the bubble cloud under the surface, 0 to 1, in z; and the square of the cascade's slope, sx² + sy², in w, whose
   * mean over a level's texel less the square of the mean slope there is the slope variance inside it. Mipmapped as
   * `surfaceTexture` is. Crests add to the foam as they fold, and it fades over
   * `WAVE_FOAM_LIFETIME_SECONDS` where they have passed, so it trails behind the waves that broke, drifting downwind
   * (`foamDriftMetersPerSecond`) and spreading (`WAVE_FOAM_SPREAD_SHARE`). The bubbles do likewise, over
   * `WAVE_BUBBLE_LIFETIME_SECONDS` and `WAVE_BUBBLE_SPREAD_SHARE`.
   */
  readonly foamTexture: StorageArrayTexture
  /** Φ⁻¹ of the share of each cascade's surface breaking at any moment: how far below its mean the Jacobian falls there. */
  readonly breakingScore = uniform(-8)
  /** Choppiness λ: how far the surface moves towards the crests (`choppinessForWind`). */
  readonly choppiness = uniform(WAVE_CHOPPINESS)
  /**
   * How fast the foam left on the water drifts, metres per second east and north: the surface's wind drift
   * (`WAVE_FOAM_WIND_DRIFT_SHARE` of the wind), set by `WaveSurface.setWind`.
   */
  readonly foamDriftMetersPerSecond = new Vector2()
  protected readonly field: WaveField
  /** What the foam keeps of itself this frame: exp(-Δt / lifetime). */
  protected readonly foamKept = uniform(0)
  /** What the bubble cloud keeps of itself this frame: exp(-Δt / `WAVE_BUBBLE_LIFETIME_SECONDS`). */
  protected readonly bubblesKept = uniform(0)
  /** How far the water at a texel came from since the last step, metres east and north: the drift times the step. */
  protected readonly foamBackTraceMeters = uniform(new Vector2())
  /**
   * Where the previous step's foam starts in `foam`, elements: 0 or the cell count. The step writes the other half, then
   * the halves swap.
   */
  protected readonly foamReadOffset = uniform(0, 'int')
  /** Per cascade: the spread of its Jacobian per unit choppiness, the root of its slope variance. */
  protected readonly cascadeSpreads: StorageBufferNode<'float'>
  /** Per cascade: its texels per metre, to turn the drift into texels. */
  protected readonly cascadeTexelsPerMeter: StorageBufferNode<'float'>
  /**
   * Per cascade, this step: the blur's weight east and north for the foam, then for the bubbles, the resampling's own
   * spread taken off (`foamResampledDiffusionWeight`), as the fraction the back-trace lands at differs by cascade and axis.
   */
  protected readonly cascadeDiffusionWeights: StorageBufferNode<'vec4'>
  /** Two halves of every cell's (foam, bubbles): the previous step's and this one's, in turn (`foamReadOffset`). */
  protected readonly foam: StorageBufferNode<'vec2'>
  protected readonly cellCount: number
  protected lastTimeSeconds: number | null = null
  /** The time as a share of `WAVE_REPEAT_PERIOD_SECONDS`, reduced in 64-bit on the CPU. */
  protected readonly periodShare = uniform(0)
  protected readonly spectrum: StorageBufferNode<'vec4'>
  protected readonly waves: StorageBufferNode<'vec4'>
  protected readonly kernels: ComputeNode[]
  /** Every storage buffer, freed with the field. */
  protected readonly buffers: ReadonlyArray<{ readonly value: { dispose(): void } }>
  protected uploadedVersion = -1
  protected uploadedDispersionVersion = -1

  constructor(field: WaveField) {
    this.field = field
    const size = field.gridSize
    const layers = field.cascades.length
    const cells = size * size
    const count = cells * layers

    this.surfaceTexture = createStorageTexture(size, layers, true)
    this.foldTexture = createStorageTexture(size, layers, false)
    this.foamTexture = createStorageTexture(size, layers, true)
    this.cascadeSpreads = instancedArray(layers, 'float')
    this.cascadeTexelsPerMeter = instancedArray(
      Float32Array.from(field.cascades, cascade => size / cascade.lengthMeters),
      'float',
    )
    this.cascadeDiffusionWeights = instancedArray(layers, 'vec4')
    this.foam = instancedArray(count * 2, 'vec2')
    this.cellCount = count

    this.spectrum = instancedArray(count, 'vec4')
    this.waves = instancedArray(count, 'vec4')
    // Between the row and the column pass, two lanes of complex values: [slopes, ∂Dx/∂x + i ∂Dy/∂y] and
    // [∂Dx/∂y + i height, Dx + i Dy].
    const surface = instancedArray(count, 'vec4')
    const fold = instancedArray(count, 'vec4')
    const twiddleTable = createFourierTwiddles(size)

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
        vec4(
          xy.mul(heightReal).sub(heightImaginary),
          xy.mul(heightImaginary).add(heightReal),
          displacementReal,
          displacementImaginary,
        ).toVar() as unknown as Node<'vec4'>,
      ]
    }

    // The previous step's foam and bubbles at (column, row) of `cascade`, carried by the drift and spread: traced back
    // to where the water came from, then 4 × 4 texels around it, bilinear blurred by the diffusion (`foamGatherWeights`),
    // wrapping as the tile does. Both read the same texels, each with its own blur.
    const gatherFoam = (cascade: Node<'int'>, column: Node<'int'>, row: Node<'int'>): Node<'vec2'> => {
      const traced = vec2(float(column), float(row))
        .sub(this.foamBackTraceMeters.mul(this.cascadeTexelsPerMeter.element(cascade)))
        .toVar()
      const cell = floor(traced).toVar()
      const fraction = traced.sub(cell).toVar()
      const firstColumn = int(cell.x).sub(1).toVar()
      const firstRow = int(cell.y).sub(1).toVar()
      const start = this.foamReadOffset.add(cascade.mul(cells)).toVar()
      const diffusion = this.cascadeDiffusionWeights.element(cascade).toVar()
      const weights = (along: Node<'float'>, weight: Node<'float'>) => foamGatherWeights(along, weight, nodeArithmetic).map(value => value.toVar())
      const foamColumns = weights(fraction.x as unknown as Node<'float'>, diffusion.x as unknown as Node<'float'>)
      const foamRows = weights(fraction.y as unknown as Node<'float'>, diffusion.y as unknown as Node<'float'>)
      const bubbleColumns = weights(fraction.x as unknown as Node<'float'>, diffusion.z as unknown as Node<'float'>)
      const bubbleRows = weights(fraction.y as unknown as Node<'float'>, diffusion.w as unknown as Node<'float'>)
      // The size is a power of two: the mask wraps negative indices too.
      const columns = [0, 1, 2, 3].map(step =>
        firstColumn
          .add(step)
          .bitAnd(size - 1)
          .toVar(),
      )
      let foam: Node = float(0)
      let bubbles: Node = float(0)

      for (let rowStep = 0; rowStep < 4; rowStep++) {
        const rowStart = start
          .add(
            firstRow
              .add(rowStep)
              .bitAnd(size - 1)
              .mul(size),
          )
          .toVar()
        let foamRow: Node = float(0)
        let bubbleRow: Node = float(0)

        for (let columnStep = 0; columnStep < 4; columnStep++) {
          const value = this.foam.element(rowStart.add(columns[columnStep]!)).toVar()

          foamRow = (foamRow as Node<'float'>).add(value.x.mul(foamColumns[columnStep]!))
          bubbleRow = (bubbleRow as Node<'float'>).add(value.y.mul(bubbleColumns[columnStep]!))
        }

        foam = (foam as Node<'float'>).add((foamRow as Node<'float'>).mul(foamRows[rowStep]!))
        bubbles = (bubbles as Node<'float'>).add((bubbleRow as Node<'float'>).mul(bubbleRows[rowStep]!))
      }

      return vec2(foam as Node<'float'>, bubbles as Node<'float'>) as unknown as Node<'vec2'>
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
      const carried = gatherFoam(cascade, column, row)
      const foam = max(carried.x.mul(this.foamKept), breaking)
      const bubbles = max(carried.y.mul(this.bubblesKept), breaking)

      this.foam.element(int(count).sub(this.foamReadOffset).add(index)).assign(vec2(foam, bubbles))
      storageTexture(this.foamTexture, texel, vec4(foam, folded.x, bubbles, value.x.mul(value.x).add(value.y.mul(value.y))))
        .depth(cascade)
        .toStack()
    }

    // One dispatch per direction (`fourierPass`): the row pass advances the spectrum as it reads it, the column pass
    // writes the textures and the foam from what its last stage leaves in registers. Two lanes of `size` vec4 each in
    // workgroup memory: 8 KiB at 256, 16 KiB (WebGPU's floor) at 512.
    const transform = (horizontal: boolean): ComputeNode =>
      fourierPass({
        size,
        layers,
        horizontal,
        twiddles: twiddleTable,
        lanes: 2,
        load: (along, line) => {
          const at = line.element(along)

          if (horizontal) return advance(at.toVar() as unknown as Node<'int'>)

          return [surface.element(at) as unknown as Node<'vec4'>, fold.element(at) as unknown as Node<'vec4'>]
        },
        store: (position, values, line) => {
          const at = line.element(position)

          if (horizontal) {
            surface.element(at).assign(values[0]!)
            fold.element(at).assign(values[1]!)
          } else {
            resolve(at.toVar() as unknown as Node<'int'>, line.layer, line.across, position, values as Lanes)
          }
        },
      })

    // The mip chains of the surface and foam textures, one dispatch a level: each invocation averages the 2 × 2 texels
    // above its own, of both textures, in every cascade. The level above is bound read-only on its own, so a dispatch
    // reads one level and writes the next.
    const downsample = (level: number): ComputeNode => {
      const side = waveMipLevelSize(size, level)
      const source = (texture: StorageArrayTexture) => {
        const node = storageTexture(texture)
          .setMipLevel(level - 1)
          .toReadOnly()

        // Its own binding: merged by the texture with the write below, it would bind that level, write-only.
        ;(node as unknown as { mergeable: boolean }).mergeable = false

        return node
      }
      const surfaceAbove = source(this.surfaceTexture)
      const foamAbove = source(this.foamTexture)

      return Fn(() => {
        const index = instanceIndex.toInt()
        const cascade = index.div(side * side).toVar()
        const within = index.mod(side * side)
        const column = within.mod(side).toVar()
        const row = within.div(side).toVar()
        const mean = (above: typeof surfaceAbove): Node<'vec4'> => {
          let sum: Node = vec4(0)

          for (const [dx, dy] of [
            [0, 0],
            [1, 0],
            [0, 1],
            [1, 1],
          ] as const) {
            sum = (sum as Node<'vec4'>).add(above.load(ivec2(column.mul(2).add(dx), row.mul(2).add(dy))).depth(cascade))
          }

          return (sum as Node<'vec4'>).mul(0.25) as unknown as Node<'vec4'>
        }
        const texel = ivec2(column, row)

        storageTexture(this.surfaceTexture, texel, mean(surfaceAbove)).depth(cascade).setMipLevel(level).toStack()
        storageTexture(this.foamTexture, texel, mean(foamAbove)).depth(cascade).setMipLevel(level).toStack()
      })().compute(side * side * layers, [Math.min(64, side * side)])
    }
    const mipKernels = Array.from({ length: waveMipLevelCount(size) - 1 }, (_, index) => downsample(index + 1))

    this.kernels = [transform(true), transform(false), ...mipKernels]
    this.buffers = [
      this.spectrum,
      this.waves,
      surface,
      fold,
      twiddleTable,
      this.cascadeSpreads,
      this.cascadeTexelsPerMeter,
      this.cascadeDiffusionWeights,
      this.foam,
    ]
  }

  /** Advances the waves to `timeSeconds` on the GPU, uploading the spectrum first if the sea state changed. */
  update(renderer: WebGPURenderer, timeSeconds: number): void {
    if (this.uploadedDispersionVersion !== this.field.dispersionVersion) {
      this.field.writeWaves(this.waves.value.array as Float32Array)
      this.waves.value.needsUpdate = true
      this.uploadedDispersionVersion = this.field.dispersionVersion
    }

    if (this.uploadedVersion !== this.field.seaStateVersion) {
      this.field.writeSpectrum(this.spectrum.value.array as Float32Array)
      this.spectrum.value.needsUpdate = true
      const spreads = this.cascadeSpreads.value.array as Float32Array

      this.field.cascades.forEach((cascade, index) => {
        spreads[index] = Math.sqrt(cascade.meanSquareSlope)
      })
      this.cascadeSpreads.value.needsUpdate = true
      this.uploadedVersion = this.field.seaStateVersion
    }

    this.periodShare.value = (timeSeconds % WAVE_REPEAT_PERIOD_SECONDS) / WAVE_REPEAT_PERIOD_SECONDS
    const deltaSeconds = this.lastTimeSeconds === null ? null : timeSeconds - this.lastTimeSeconds
    const stepSeconds = foamStepSeconds(deltaSeconds)

    this.foamKept.value = foamKept(deltaSeconds)
    this.bubblesKept.value = foamKept(deltaSeconds, WAVE_BUBBLE_LIFETIME_SECONDS)
    this.foamBackTraceMeters.value.copy(this.foamDriftMetersPerSecond).multiplyScalar(stepSeconds)
    const size = this.field.gridSize
    const foamTarget = foamDiffusionWeight(WAVE_FOAM_SPREAD_SHARE * size, WAVE_FOAM_LIFETIME_SECONDS, stepSeconds)
    const bubbleTarget = foamDiffusionWeight(WAVE_BUBBLE_SPREAD_SHARE * size, WAVE_BUBBLE_LIFETIME_SECONDS, stepSeconds)
    const diffusion = this.cascadeDiffusionWeights.value.array as Float32Array
    const backTrace = this.foamBackTraceMeters.value

    this.field.cascades.forEach((cascade, index) => {
      const texelsPerMeter = size / cascade.lengthMeters
      const east = foamTraceFraction(backTrace.x * texelsPerMeter)
      const north = foamTraceFraction(backTrace.y * texelsPerMeter)

      diffusion[index * 4] = foamResampledDiffusionWeight(foamTarget, east)
      diffusion[index * 4 + 1] = foamResampledDiffusionWeight(foamTarget, north)
      diffusion[index * 4 + 2] = foamResampledDiffusionWeight(bubbleTarget, east)
      diffusion[index * 4 + 3] = foamResampledDiffusionWeight(bubbleTarget, north)
    })
    this.cascadeDiffusionWeights.value.needsUpdate = true
    this.lastTimeSeconds = timeSeconds
    // One compute pass, one submit: each dispatch sees what the previous one wrote.
    void renderer.compute(this.kernels)
    // What this step wrote is what the next one reads.
    this.foamReadOffset.value = this.cellCount - this.foamReadOffset.value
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

/**
 * What the foam keeps of itself over `deltaSeconds` of the waves' clock: exp(-Δt / lifetime). None on the first frame or
 * when the clock jumps back (the foam then is not this sea's); a jump forward of more than a second counts as one
 * (`foamStepSeconds`).
 * @example
 * import { foamKept } from '@earthkit/water/nodes'
 *
 * // What foam keeps over a 1/60 s frame; 0 on the first frame, when there is no earlier clock.
 * const kept = foamKept(1 / 60)
 * const first = foamKept(null)
 */
export const foamKept = (deltaSeconds: number | null, lifetimeSeconds = WAVE_FOAM_LIFETIME_SECONDS): number => {
  if (deltaSeconds === null || !(deltaSeconds >= 0)) return 0

  return Math.exp(-foamStepSeconds(deltaSeconds) / lifetimeSeconds)
}

/** `FoamArithmetic` on float nodes. */
const nodeArithmetic: FoamArithmetic<Node<'float'>> = {
  add: (value, other) => value.add(other) as unknown as Node<'float'>,
  multiply: (value, other) => value.mul(other) as unknown as Node<'float'>,
}

/** A half-float RGBA array texture of `layers` cascades, repeating; with its whole mip chain (which the field builds itself) when `mipmapped`. */
const createStorageTexture = (size: number, layers: number, mipmapped: boolean): StorageArrayTexture => {
  const texture = new StorageArrayTexture(size, size, layers)

  texture.type = HalfFloatType
  texture.wrapS = RepeatWrapping
  texture.wrapT = RepeatWrapping
  texture.minFilter = mipmapped ? LinearMipmapLinearFilter : LinearFilter
  texture.magFilter = LinearFilter
  // The levels are allocated, never generated by the renderer: `mipmapsAutoUpdate` stays false.
  texture.generateMipmaps = mipmapped

  return texture
}

export { bitReversed, createFourierStages, FOURIER_STAGE_STEPS, fourierStageIndices, type FourierStage, type IndexArithmetic } from './fourierPass.js'
