import { createFourierPlan, inverseTransform2D } from './fft.js'

/**
 * The math of the interactive waves (`WaveInteraction`), shared by the GPU and a CPU reference: Tessendorf's eWave
 * (2014), the exact step of linear deep-water waves on a grid in Fourier space, forced by moving pressure patches
 * (Havelock's ship). The step's equations: docs/spike/SPIKE.md, "Interactive waves".
 */

/** Gravity at the surface, m/s². */
export const WAVE_INTERACTION_GRAVITY = 9.81
/** Seawater's density, kg/m³, which turns a pressure into the potential's forcing. */
export const WAVE_INTERACTION_WATER_DENSITY = 1025
/** The side of the interactive waves' square, metres: about 1.5 m a texel at 256, sharp for wakes from about 3 m/s. */
export const WAVE_INTERACTION_LENGTH_METERS = 384
/** The share of the square's side along each edge where the waves are absorbed (a sponge layer), so none wraps round. */
export const WAVE_INTERACTION_SPONGE_SHARE = 0.125
/** How fast the sponge absorbs at the very edge, per second (rising as the square of the depth into it). */
export const WAVE_INTERACTION_SPONGE_RATE_PER_SECOND = 6
/** How long the foam pressures leave on the water lasts, seconds (an exponential's time constant). */
export const WAVE_INTERACTION_FOAM_LIFETIME_SECONDS = 25
/** The steepness (slope) where the interactive waves start to break into foam, and where they all do. */
export const WAVE_INTERACTION_BREAKING_SLOPES = [0.3, 0.5] as const
/** The longest step, seconds: a slower frame steps this far (exact for the waves, the forcing splits more coarsely beyond). */
export const WAVE_INTERACTION_MAXIMUM_STEP_SECONDS = 1 / 20
/** How long a new pressure takes to press in full, seconds, so a boat that appears does not drop into the water. */
export const WAVE_INTERACTION_RAMP_SECONDS = 1.5
/**
 * How fast the shortest waves the grid holds (at its Nyquist wavenumber) die away, per second; a wave at half that
 * wavenumber dies 256 times slower (the rate goes as k⁸). The grid cannot draw waves of two or three texels: unchecked,
 * the hulls' pressures leave them piling up by the bows (deep water's short waves are slow), and they show as squares of
 * foam and facets. Real ones break up into turbulence there; this keeps the waves to those the grid resolves.
 */
export const WAVE_INTERACTION_SHORT_WAVE_DAMPING_PER_SECOND = 6
/** How long the waves run on with no pressure over them before they stop (and their cost), seconds. */
export const WAVE_INTERACTION_SLEEP_SECONDS = 45

/** Arithmetic on a value of type `Value`: numbers on the CPU, shader nodes on the GPU. */
export interface InteractionArithmetic<Value> {
  constant(value: number): Value
  add(value: Value, other: Value): Value
  subtract(value: Value, other: Value): Value
  multiply(value: Value, other: Value): Value
  divide(value: Value, other: Value): Value
  squareRoot(value: Value): Value
  sine(value: Value): Value
  cosine(value: Value): Value
  exponential(value: Value): Value
  maximum(value: Value, other: Value): Value
  minimum(value: Value, other: Value): Value
}

/**
 * The step's coefficients at wavenumber `k` (rad/m, above 0) over `deltaSeconds`: cos(ωΔt), (k / ω) sin(ωΔt), what
 * φ adds to h, and (g / ω) sin(ωΔt), what h takes from φ.
 * @example
 * import { interactionStepCoefficients, numberInteractionArithmetic } from '@earthkit/water/physics'
 *
 * // What a 20 ms step does to a wave of wavenumber 0.2 rad/m (31 m long).
 * const coefficients = interactionStepCoefficients(0.2, 0.02, numberInteractionArithmetic)
 */
export const interactionStepCoefficients = <Value>(
  wavenumber: Value,
  deltaSeconds: Value,
  arithmetic: InteractionArithmetic<Value>,
): { cosine: Value; heightFromPotential: Value; potentialFromHeight: Value } => {
  const { constant, multiply, divide, squareRoot, sine, cosine, maximum } = arithmetic
  const clampedWavenumber = maximum(wavenumber, constant(1e-9))
  const frequency = squareRoot(multiply(constant(WAVE_INTERACTION_GRAVITY), clampedWavenumber))
  const phase = multiply(frequency, deltaSeconds)
  const sinePhase = sine(phase)

  return {
    cosine: cosine(phase),
    heightFromPotential: multiply(divide(clampedWavenumber, frequency), sinePhase),
    potentialFromHeight: multiply(divide(constant(WAVE_INTERACTION_GRAVITY), frequency), sinePhase),
  }
}

/**
 * What a step of `deltaSeconds` keeps of a wave at `wavenumber` on a grid whose Nyquist wavenumber (π / texel) is
 * `nyquistWavenumber`: exp(-rate Δt (k / k_N)⁸), `WAVE_INTERACTION_SHORT_WAVE_DAMPING_PER_SECOND` the rate.
 * @example
 * import { numberInteractionArithmetic, shortWaveKept } from '@earthkit/water/physics'
 *
 * // On a grid whose Nyquist wavenumber is 2 rad/m, the share a wave at 1.5 rad/m keeps over a 1/60 s step.
 * const kept = shortWaveKept(1.5, 2, 1 / 60, numberInteractionArithmetic)
 */
export const shortWaveKept = <Value>(wavenumber: Value, nyquistWavenumber: number, deltaSeconds: Value, arithmetic: InteractionArithmetic<Value>): Value => {
  const { constant, multiply } = arithmetic
  const relative = multiply(wavenumber, constant(1 / nyquistWavenumber))
  const squared = multiply(relative, relative)
  const fourth = multiply(squared, squared)

  return arithmetic.exponential(multiply(multiply(fourth, fourth), multiply(deltaSeconds, constant(-WAVE_INTERACTION_SHORT_WAVE_DAMPING_PER_SECOND))))
}

/** A pressure patch's half length along its heading and half width across it, metres. */
export interface PressurePatchExtent<Value> {
  /** Half its length along its heading, metres. */
  halfLengthMeters: Value
  /** Half its width across its heading, metres. */
  halfWidthMeters: Value
}

/**
 * The weight of a pressure patch at a point `along` (metres ahead) and `across` (metres to starboard) of its centre, 0 to 1:
 * (1 - r²)² over the ellipse of its half length and half width, smooth to its edge so it radiates no grid-scale ripples.
 * @example
 * import { numberInteractionArithmetic, pressureWeight } from '@earthkit/water/physics'
 *
 * // Half way along a 12 m long, 4 m wide hull's patch, on its centre line.
 * const weight = pressureWeight(3, 0, { halfLengthMeters: 6, halfWidthMeters: 2 }, numberInteractionArithmetic)
 */
export const pressureWeight = <Value>(along: Value, across: Value, patch: PressurePatchExtent<Value>, arithmetic: InteractionArithmetic<Value>): Value => {
  const { constant, add, subtract, multiply, divide, maximum } = arithmetic
  const alongShare = divide(along, patch.halfLengthMeters)
  const acrossShare = divide(across, patch.halfWidthMeters)
  const inside = maximum(subtract(constant(1), add(multiply(alongShare, alongShare), multiply(acrossShare, acrossShare))), constant(0))

  return multiply(inside, inside)
}

/**
 * What the sponge keeps of the waves over a step at `distanceTexels` from the nearest edge of a square `size` texels a side:
 * exp(-rate Δt s²), s the depth into the sponge (1 at the edge, 0 past `WAVE_INTERACTION_SPONGE_SHARE` of the side).
 * @example
 * import { numberInteractionArithmetic, spongeKept } from '@earthkit/water/physics'
 *
 * // What a texel 2 texels from the edge of a 256 texel square keeps over a 1/60 s step.
 * const kept = spongeKept(2, 256, 1 / 60, numberInteractionArithmetic)
 */
export const spongeKept = <Value>(distanceTexels: Value, size: number, deltaSeconds: Value, arithmetic: InteractionArithmetic<Value>): Value => {
  const { constant, subtract, multiply, divide, maximum, minimum } = arithmetic
  const width = size * WAVE_INTERACTION_SPONGE_SHARE
  const depth = minimum(maximum(divide(subtract(constant(width), distanceTexels), constant(width)), constant(0)), constant(1))
  const rate = multiply(multiply(depth, depth), multiply(constant(WAVE_INTERACTION_SPONGE_RATE_PER_SECOND), deltaSeconds))

  return arithmetic.exponential(multiply(rate, constant(-1)))
}

/**
 * The signed wavenumber of index `index` of `size` along a square `lengthMeters` a side, rad/m (negative past the middle).
 * @example
 * import { interactionWavenumber, WAVE_INTERACTION_LENGTH_METERS } from '@earthkit/water/physics'
 *
 * // The wavenumber of the third column of a 256 texel square, rad/m.
 * const wavenumber = interactionWavenumber(2, 256, WAVE_INTERACTION_LENGTH_METERS)
 */
export const interactionWavenumber = (index: number, size: number, lengthMeters: number): number => {
  return ((2 * Math.PI) / lengthMeters) * (index < size / 2 ? index : index - size)
}

/** `InteractionArithmetic` on numbers. */
export const numberInteractionArithmetic: InteractionArithmetic<number> = {
  /** The number itself. */
  constant: value => value,
  /** `value + other`. */
  add: (value, other) => value + other,
  /** `value - other`. */
  subtract: (value, other) => value - other,
  /** `value * other`. */
  multiply: (value, other) => value * other,
  /** `value / other`. */
  divide: (value, other) => value / other,
  /** `√value`. */
  squareRoot: Math.sqrt,
  /** `sin(value)`. */
  sine: Math.sin,
  /** `cos(value)`. */
  cosine: Math.cos,
  /** `e ^ value`. */
  exponential: Math.exp,
  /** The larger of the two. */
  maximum: Math.max,
  /** The smaller of the two. */
  minimum: Math.min,
}

/** A pressure patch on the grid, for the CPU reference: centre and axes in the grid's metres (x east, y north). */
export interface InteractionPressure {
  /** East of the grid's south-west corner, metres. */
  xMeters: number
  /** North of the grid's south-west corner, metres. */
  yMeters: number
  /** Where it heads, radians from east towards north. */
  headingRadians: number
  /** Half its length along its heading, metres. */
  halfLengthMeters: number
  /** Half its width across its heading, metres. */
  halfWidthMeters: number
  /** The pressure at its centre, pascals. */
  pressurePascals: number
}

/** The interactive waves on the CPU: the same step as the GPU's, in 64-bit, for tests and tools. */
export interface InteractionGrid {
  /** Texels a side. */
  size: number
  /** The square's side, metres. */
  lengthMeters: number
  /** Heights, metres, row after row from the south-west corner (texel centres at (i + 0.5) × the texel). */
  height: Float64Array
  /** Velocity potential at the surface, m²/s, laid out as `height`. */
  potential: Float64Array
}

/**
 * A grid of `size` texels a side, `lengthMeters` across, with calm water: no height, no potential.
 * @example
 * import { createInteractionGrid } from '@earthkit/water/physics'
 *
 * const grid = createInteractionGrid(64)
 */
export const createInteractionGrid = (size: number, lengthMeters = WAVE_INTERACTION_LENGTH_METERS): InteractionGrid => {
  return { size, lengthMeters, height: new Float64Array(size * size), potential: new Float64Array(size * size) }
}

/**
 * Steps `grid` by `deltaSeconds` as the GPU does: the pressures lower the potential, the sponge absorbs at the edges, then
 * one forward FFT of h + iφ, the exact step per wavenumber (the shortest waves damped, `shortWaveKept`), and one inverse FFT.
 * @example
 * import { createInteractionGrid, stepInteractionGrid } from '@earthkit/water/physics'
 *
 * // A 4 kN/m² patch 20 m by 8 m, moving east at the centre of a 64 texel grid, for one 1/60 s step.
 * const grid = createInteractionGrid(64)
 * stepInteractionGrid(grid, 1 / 60, [
 *   { xMeters: 192, yMeters: 192, headingRadians: 0, halfLengthMeters: 10, halfWidthMeters: 4, pressurePascals: 4000 },
 * ])
 */
export const stepInteractionGrid = (grid: InteractionGrid, deltaSeconds: number, pressures: ReadonlyArray<InteractionPressure>): void => {
  const { size, lengthMeters, height, potential } = grid
  const arithmetic = numberInteractionArithmetic
  const texel = lengthMeters / size
  const plan = createFourierPlan(size)
  const packed = new Float64Array(size * size * 2)

  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const index = row * size + column
      const x = (column + 0.5) * texel
      const y = (row + 0.5) * texel
      let forcing = 0

      for (const pressure of pressures) {
        const dx = x - pressure.xMeters
        const dy = y - pressure.yMeters
        const along = dx * Math.cos(pressure.headingRadians) + dy * Math.sin(pressure.headingRadians)
        const across = dx * Math.sin(pressure.headingRadians) - dy * Math.cos(pressure.headingRadians)

        forcing += pressure.pressurePascals * pressureWeight(along, across, pressure, arithmetic)
      }

      const distance = Math.min(column + 0.5, row + 0.5, size - column - 0.5, size - row - 0.5)
      const kept = spongeKept(distance, size, deltaSeconds, arithmetic)

      // The conjugate of h + iφ: its inverse transform, conjugated, is the forward one.
      packed[index * 2] = height[index]! * kept
      packed[index * 2 + 1] = -(potential[index]! - (deltaSeconds * forcing) / WAVE_INTERACTION_WATER_DENSITY) * kept
    }
  }

  inverseTransform2D(packed, plan)
  const stepped = new Float64Array(size * size * 2)
  const normalisation = 1 / (size * size)

  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const index = row * size + column
      const mirror = ((size - row) % size) * size + ((size - column) % size)
      // Z = conj(transform), and its mirror's conjugate is the transform at the mirror.
      const real = packed[index * 2]!
      const imaginary = -packed[index * 2 + 1]!
      const mirrorReal = packed[mirror * 2]!
      const mirrorImaginary = packed[mirror * 2 + 1]!
      // H = (Z + conj(Z(-k))) / 2, Φ = (Z - conj(Z(-k))) / 2i.
      const heightReal = ((real + mirrorReal) / 2) * normalisation
      const heightImaginary = ((imaginary + mirrorImaginary) / 2) * normalisation
      const potentialReal = ((imaginary - mirrorImaginary) / 2) * normalisation
      const potentialImaginary = (-(real - mirrorReal) / 2) * normalisation
      const kx = interactionWavenumber(column, size, lengthMeters)
      const ky = interactionWavenumber(row, size, lengthMeters)
      const wavenumber = Math.hypot(kx, ky)

      if (wavenumber === 0) continue

      const { cosine, heightFromPotential, potentialFromHeight } = interactionStepCoefficients(wavenumber, deltaSeconds, arithmetic)
      const kept = shortWaveKept(wavenumber, Math.PI / texel, deltaSeconds, arithmetic)
      const nextHeightReal = (cosine * heightReal + heightFromPotential * potentialReal) * kept
      const nextHeightImaginary = (cosine * heightImaginary + heightFromPotential * potentialImaginary) * kept
      const nextPotentialReal = (cosine * potentialReal - potentialFromHeight * heightReal) * kept
      const nextPotentialImaginary = (cosine * potentialImaginary - potentialFromHeight * heightImaginary) * kept

      stepped[index * 2] = nextHeightReal - nextPotentialImaginary
      stepped[index * 2 + 1] = nextHeightImaginary + nextPotentialReal
    }
  }

  inverseTransform2D(stepped, plan)
  for (let index = 0; index < size * size; index++) {
    height[index] = stepped[index * 2]!
    potential[index] = stepped[index * 2 + 1]!
  }
}
