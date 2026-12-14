/**
 * The surf's refraction: the phase of a swell coming in from open water over the depth cache's map, from the eikonal
 * `|∇φ| = k(h)` (linear dispersion), solved by fixed-point iterations of Godunov's upwind update, and `lit`, how much of
 * the swell reaches each texel along the rays. Shared by the GPU (`WaveSurfRefraction`) and the CPU's reference
 * (`solveSurfRefraction`) through a generic arithmetic. See docs/spike/SPIKE.md, "Surf refraction: the eikonal".
 */

/** Map texels per side of one of the solver's samples: it solves on a quarter of the depth cache's resolution. */
export const SURF_REFRACTION_COARSENING = 4
/** Iterations each frame while a solve runs: one dispatch each, over every sample. */
export const SURF_REFRACTION_ITERATIONS_PER_FRAME = 32
/** The phase deviation of a sample no wave reaches (land), radians: larger than any reached. */
export const SURF_REFRACTION_UNREACHED = 1e9
/** The shallowest depth the dispersion takes, metres: the swash's (as the surf's other sums). */
const SHALLOWEST_METERS = 0.2
/** `k h` past which `tanh` is 1 to a float (and some GPUs' `tanh` overflows). */
const DEEP_PRODUCT = 10

/**
 * Iterations a solve takes on a map of `samples` a side: twice across it, so a front reaches every sample by a path
 * twice the map's width, as round an island or into a bay (each iteration carries it a sample at least). A multiple of
 * `SURF_REFRACTION_ITERATIONS_PER_FRAME`.
 * @example
 * import { surfRefractionIterations } from '@earthkit/water/physics'
 *
 * // A map 64 samples a side takes 128 iterations, 4 frames of 32.
 * const iterations = surfRefractionIterations(64)
 */
export const surfRefractionIterations = (samples: number): number => {
  return Math.ceil((2 * samples) / SURF_REFRACTION_ITERATIONS_PER_FRAME) * SURF_REFRACTION_ITERATIONS_PER_FRAME
}

/** Arithmetic on a value of type `Value` (and its booleans `Condition`): numbers on the CPU, shader nodes on the GPU. */
export interface SurfRefractionArithmetic<Value, Condition> {
  /** `value + other`. */
  add(value: Value, other: Value | number): Value
  /** `value - other`. */
  subtract(value: Value, other: Value | number): Value
  /** `value * other`. */
  multiply(value: Value, other: Value | number): Value
  /** `value / other`. */
  divide(value: Value, other: Value | number): Value
  /** The smaller of the two. */
  minimum(value: Value, other: Value | number): Value
  /** The larger of the two. */
  maximum(value: Value, other: Value | number): Value
  /** `|value|`. */
  absolute(value: Value): Value
  /** `√value`. */
  squareRoot(value: Value): Value
  /** `value ^ exponent`. */
  power(value: Value, exponent: number): Value
  /** `tanh(value)`. */
  hyperbolicTangent(value: Value): Value
  /** `value >= other`. */
  atLeast(value: Value, other: Value | number): Condition
  /** `whenTrue` where `condition` holds, else `whenFalse`. */
  select(condition: Condition, whenTrue: Value, whenFalse: Value): Value
}

/** `SurfRefractionArithmetic` on numbers. */
export const numberSurfRefractionArithmetic: SurfRefractionArithmetic<number, boolean> = {
  /** `value + other`. */
  add: (value, other) => value + other,
  /** `value - other`. */
  subtract: (value, other) => value - other,
  /** `value * other`. */
  multiply: (value, other) => value * other,
  /** `value / other`. */
  divide: (value, other) => value / other,
  /** The smaller of the two. */
  minimum: (value, other) => Math.min(value, other),
  /** The larger of the two. */
  maximum: (value, other) => Math.max(value, other),
  /** `|value|`. */
  absolute: value => Math.abs(value),
  /** `√value`. */
  squareRoot: value => Math.sqrt(value),
  /** `value ^ exponent`. */
  power: (value, exponent) => value ** exponent,
  /** `tanh(value)`. */
  hyperbolicTangent: value => Math.tanh(value),
  /** `value >= other`. */
  atLeast: (value, other) => value >= other,
  /** `whenTrue` where `condition` holds, else `whenFalse`. */
  select: (condition, whenTrue, whenFalse) => (condition ? whenTrue : whenFalse),
}

/**
 * The wavenumber of waves of deep-water wavenumber `deep` (`ω² / g`, rad/m) in water `depthMeters` deep, rad/m: the
 * linear dispersion relation `ω² = g k tanh(k h)` solved by Fenton & McKee's (1990) explicit approximation,
 * `k₀ / tanh((k₀ h)^¾)^⅔` (within 1.5 %), refined by two Newton steps (to about 1e-7). Exactly `k₀` in deep water (`k₀ h` from 10), `ω / √(g h)`
 * in the shallows.
 * @example
 * import { deepWavenumber, dispersionWavenumber, numberSurfRefractionArithmetic } from '@earthkit/water/physics'
 *
 * // The generic form runs on numbers here; the sea's GPU solver runs it on shader nodes.
 * const wavenumber = dispersionWavenumber(deepWavenumber(10), 4, numberSurfRefractionArithmetic)
 */
export const dispersionWavenumber = <Value, Condition>(deep: Value, depthMeters: Value, arithmetic: SurfRefractionArithmetic<Value, Condition>): Value => {
  const { add, subtract, multiply, divide, minimum, maximum, power, hyperbolicTangent, atLeast, select } = arithmetic
  const depth = maximum(depthMeters, SHALLOWEST_METERS)
  const deepProduct = minimum(multiply(deep, depth), DEEP_PRODUCT)
  let wavenumber = divide(deep, power(hyperbolicTangent(power(deepProduct, 0.75)), 2 / 3))

  for (let step = 0; step < 2; step++) {
    const product = minimum(multiply(wavenumber, depth), DEEP_PRODUCT)
    const tangent = hyperbolicTangent(product)
    // f(k) = k tanh(k h) − k₀, f'(k) = tanh(k h) + k h (1 − tanh²(k h)).
    const residual = subtract(multiply(wavenumber, tangent), deep)
    const slope = add(tangent, multiply(product, add(multiply(multiply(tangent, tangent), -1), 1)))

    wavenumber = subtract(wavenumber, divide(residual, slope))
  }

  // Deep water's own, exactly, where the bottom is out of the waves' reach: the plane wave stays exact there.
  return select(atLeast(multiply(deep, depth), DEEP_PRODUCT), deep, wavenumber)
}

/**
 * `dispersionWavenumber` on numbers.
 * @example
 * import { deepWavenumber, dispersionWavenumberOf } from '@earthkit/water/physics'
 *
 * // 10 s waves in 4 m of water, rad/m.
 * const wavenumber = dispersionWavenumberOf(deepWavenumber(10), 4)
 */
export const dispersionWavenumberOf = (deep: number, depthMeters: number): number => {
  return dispersionWavenumber(deep, depthMeters, numberSurfRefractionArithmetic)
}

/**
 * How much the rays follow the phase rather than the swell's straight course, 0 to 1: 1 in the shallows, where waves
 * refract, 0 in water deeper than half the deep-water wavelength, where they do not feel the bottom.
 * @example
 * import { deepWavenumber, numberSurfRefractionArithmetic, surfRefractionShallowness } from '@earthkit/water/physics'
 *
 * // 1 in the shallows, 0 in water deeper than half the wavelength.
 * const shallowness = surfRefractionShallowness(deepWavenumber(10), 3, numberSurfRefractionArithmetic)
 */
export const surfRefractionShallowness = <Value, Condition>(deep: Value, depthMeters: Value, arithmetic: SurfRefractionArithmetic<Value, Condition>): Value => {
  const { add, subtract, multiply, minimum, maximum } = arithmetic
  // From a quarter (2π / k₀ / 4) to half the wavelength, as a smoothstep falling from 1 to 0: `h k₀ · 2/π − 1` runs 0 to 1.
  const ramp = minimum(maximum(subtract(multiply(multiply(depthMeters, deep), 2 / Math.PI), 1), 0), 1)

  return add(multiply(multiply(multiply(ramp, ramp), add(multiply(ramp, -2), 3)), -1), 1)
}

/** A sample's neighbours as one iteration reads them. */
export interface SurfRefractionNeighbours<Value> {
  /** Their phase deviations (`ψ`), radians: west, east, south and north; `SURF_REFRACTION_UNREACHED` on land. */
  west: Value
  east: Value
  south: Value
  north: Value
  /** How much of the swell reaches them (`lit`), 0 to 1: 0 on land. */
  westLit: Value
  eastLit: Value
  southLit: Value
  northLit: Value
}

/** What stays the same through a solve: the sample's own wavenumber and the swell's. */
export interface SurfRefractionSample<Value> {
  /** The wavenumber at the sample times the sample's size (`k h`), radians. */
  step: Value
  /** `surfRefractionShallowness` at the sample. */
  shallowness: Value
  /** The swell's plane wave's phase step from one sample to the next, `k₀ h d`, radians, east and north. */
  planeStepX: Value | number
  planeStepY: Value | number
  /** The swell's direction (where it runs to), unit, east and north. */
  directionX: Value | number
  directionY: Value | number
}

/**
 * One iteration at a sample over water: Godunov's upwind update of the eikonal, `ψ`, and the share of the swell carried
 * along its ray, `lit`. The neighbours' phases are taken relative to this sample's plane wave; the smaller of each pair
 * is the upwind one, and the two-sided solution holds where both axes are upwind within a step of each other (the front
 * crosses the sample at a slant), the one-sided otherwise. A plane wave over deep water is exact under it, at any angle.
 * @example
 * import { numberSurfRefractionArithmetic, surfRefractionUpdate } from '@earthkit/water/physics'
 *
 * const neighbours = { west: 0, east: 0, south: 0, north: 0, westLit: 1, eastLit: 1, southLit: 1, northLit: 1 }
 * const sample = { step: 0.5, shallowness: 0, planeStepX: 0.5, planeStepY: 0, directionX: 1, directionY: 0 }
 * const { phase, lit } = surfRefractionUpdate(neighbours, sample, numberSurfRefractionArithmetic)
 */
export const surfRefractionUpdate = <Value, Condition>(
  neighbours: SurfRefractionNeighbours<Value>,
  sample: SurfRefractionSample<Value>,
  arithmetic: SurfRefractionArithmetic<Value, Condition>,
): { phase: Value; lit: Value } => {
  const { add, subtract, multiply, divide, minimum, maximum, absolute, squareRoot, atLeast, select } = arithmetic
  const { step, shallowness, planeStepX, planeStepY, directionX, directionY } = sample
  const west = subtract(neighbours.west, planeStepX)
  const east = add(neighbours.east, planeStepX)
  const south = subtract(neighbours.south, planeStepY)
  const north = add(neighbours.north, planeStepY)
  const alongX = minimum(west, east)
  const alongY = minimum(south, north)
  const difference = subtract(alongX, alongY)
  const oneSided = add(minimum(alongX, alongY), step)
  const twoSided = multiply(
    add(add(alongX, alongY), squareRoot(maximum(subtract(multiply(multiply(step, step), 2), multiply(difference, difference)), 0))),
    0.5,
  )
  const phase = minimum(select(atLeast(absolute(difference), step), oneSided, twoSided), SURF_REFRACTION_UNREACHED)
  // The phase's gradient by the same upwind differences (times the sample's size): the way the waves run here.
  const fromWest = atLeast(east, west)
  const fromSouth = atLeast(north, south)
  const rise = (upwind: Value) => maximum(subtract(phase, upwind), 0)
  const gradientX = select(fromWest, rise(alongX), multiply(rise(alongX), -1))
  const gradientY = select(fromSouth, rise(alongY), multiply(rise(alongY), -1))
  const gradientLength = maximum(squareRoot(add(multiply(gradientX, gradientX), multiply(gradientY, gradientY))), 1e-9)
  // The ray: the swell's own course in deep water, the phase's in the shallows.
  const rayX = add(multiply(subtract(divide(gradientX, gradientLength), directionX), shallowness), directionX)
  const rayY = add(multiply(subtract(divide(gradientY, gradientLength), directionY), shallowness), directionY)
  const lit = upwindTransport(rayX, rayY, neighbours, arithmetic)

  return { phase, lit }
}

/**
 * The share of the swell carried to a sample along a ray running `rayX`, `rayY`: the upwind neighbours' along each axis,
 * weighted by how much the ray runs along it (first-order upwind transport).
 * @example
 * import { numberSurfRefractionArithmetic, upwindTransport } from '@earthkit/water/physics'
 *
 * const neighbours = { west: 0, east: 0, south: 0, north: 0, westLit: 1, eastLit: 0, southLit: 1, northLit: 0 }
 * // A ray running north-east takes the south-west neighbours' light.
 * const lit = upwindTransport(0.7, 0.7, neighbours, numberSurfRefractionArithmetic)
 */
export const upwindTransport = <Value, Condition>(
  rayX: Value,
  rayY: Value,
  neighbours: SurfRefractionNeighbours<Value>,
  arithmetic: SurfRefractionArithmetic<Value, Condition>,
): Value => {
  const { add, multiply, divide, absolute, atLeast, select } = arithmetic
  const weightX = absolute(rayX)
  const weightY = absolute(rayY)
  const litX = select(atLeast(rayX, 0), neighbours.westLit, neighbours.eastLit)
  const litY = select(atLeast(rayY, 0), neighbours.southLit, neighbours.northLit)

  return divide(add(multiply(litX, weightX), multiply(litY, weightY)), add(add(weightX, weightY), 1e-9))
}

/** The swell's plane wave's phase step from one sample to the next, `k₀ h d`, radians, east and north. */
export type SurfRefractionPlaneStep<Value> = Pick<SurfRefractionSample<Value>, 'planeStepX' | 'planeStepY'>

/**
 * The way the waves run at a reached sample, unit (east, north): the phase's gradient by central differences where both
 * neighbours of an axis are reached, one-sided where one is, the swell's plane wave included. `here` and the neighbours
 * are phase deviations; `planeStep` holds the plane wave's step (`k₀ h d`), as a `SurfRefractionSample` does.
 * @example
 * import { numberSurfRefractionArithmetic, surfRefractionDirection } from '@earthkit/water/physics'
 *
 * const neighbours = { west: 0, east: 0.1, south: 0, north: 0 }
 * const [directionX, directionY] = surfRefractionDirection(0.05, neighbours, { planeStepX: 0.5, planeStepY: 0 }, numberSurfRefractionArithmetic)
 */
export const surfRefractionDirection = <Value, Condition>(
  here: Value,
  neighbours: Pick<SurfRefractionNeighbours<Value>, 'west' | 'east' | 'south' | 'north'>,
  planeStep: SurfRefractionPlaneStep<Value>,
  arithmetic: SurfRefractionArithmetic<Value, Condition>,
): [Value, Value] => {
  const { add, subtract, multiply, divide, maximum, squareRoot, atLeast, select } = arithmetic
  const reached = (value: Value) => atLeast(multiply(value, -1), -SURF_REFRACTION_UNREACHED / 2)
  const axis = (before: Value, after: Value, planeStep: Value | number) => {
    const backward = subtract(here, subtract(before, planeStep))
    const forward = subtract(add(after, planeStep), here)

    return select(reached(before), select(reached(after), multiply(add(backward, forward), 0.5), backward), select(reached(after), forward, multiply(here, 0)))
  }
  const x = axis(neighbours.west, neighbours.east, planeStep.planeStepX)
  const y = axis(neighbours.south, neighbours.north, planeStep.planeStepY)
  const length = maximum(squareRoot(add(multiply(x, x), multiply(y, y))), 1e-9)

  return [divide(x, length), divide(y, length)]
}

/** How far the swell may run away from an edge (`d·n` below 0, `n` its inward normal) and the edge still count as open. */
export const SURF_REFRACTION_EDGE_TOLERANCE = 1e-6

/**
 * Which edges of the map the swell comes in over or runs along (west, east, south, north): open, open water assumed
 * beyond them. Those it leaves by are closed (nothing beyond), whose values would otherwise run back against it. Within
 * `SURF_REFRACTION_EDGE_TOLERANCE` of running along an edge counts as along it, so a direction's rounding (2e-16 off
 * east) never closes one.
 * @example
 * import { surfRefractionOpenEdges } from '@earthkit/water/physics'
 *
 * // A swell running east comes in over the west edge and leaves by the east edge; north and south run along it.
 * const [west, east, south, north] = surfRefractionOpenEdges(1, 0)
 */
export const surfRefractionOpenEdges = (directionX: number, directionY: number): [boolean, boolean, boolean, boolean] => {
  const tolerance = -SURF_REFRACTION_EDGE_TOLERANCE

  return [directionX >= tolerance, -directionX >= tolerance, directionY >= tolerance, -directionY >= tolerance]
}

/** A vector at an open edge: along the edge and inwards. */
export interface SurfRefractionEdgeVector<Value> {
  along: Value
  inward: Value
}

/**
 * The waves' wavevector at a sample on an open edge (times the sample's size), along the edge and inwards, as a plane
 * wave refracted over straight depth contours would have it there (Snell: the wavenumber along the contours is the
 * swell's own, `k₀ d·c`; the rest of `k` runs across them, the way the swell does). The contours run across the
 * `gradient` of `k h` (its differences along the edge and inwards); `planeStep` is the plane wave's step along the edge
 * and inwards. In deep water it is the swell's own, `k₀ h d`.
 * @example
 * import { numberSurfRefractionArithmetic, surfRefractionEdgeWave } from '@earthkit/water/physics'
 *
 * const wave = surfRefractionEdgeWave(0.6, { along: 0.02, inward: 0.05 }, { along: 0.5, inward: 0.2 }, numberSurfRefractionArithmetic)
 */
export const surfRefractionEdgeWave = <Value, Condition>(
  step: Value,
  gradient: SurfRefractionEdgeVector<Value>,
  planeStep: SurfRefractionEdgeVector<Value | number>,
  arithmetic: SurfRefractionArithmetic<Value, Condition>,
): { along: Value; inward: Value } => {
  const { add, subtract, multiply, divide, maximum, squareRoot, atLeast, select } = arithmetic
  // Even depth leans the gradient inwards: the contours then run along the edge.
  const { along: planeStepAlong, inward: planeStepInward } = planeStep
  const gradientAlong = gradient.along
  const gradientInward = add(gradient.inward, multiply(step, 1e-4))
  const length = maximum(squareRoot(add(multiply(gradientAlong, gradientAlong), multiply(gradientInward, gradientInward))), 1e-12)
  const acrossAlong = divide(gradientAlong, length)
  const acrossInward = divide(gradientInward, length)
  // Along the contours: (−across inward, across along).
  const contour = add(multiply(multiply(acrossInward, -1), planeStepAlong), multiply(acrossAlong, planeStepInward))
  const remaining = squareRoot(maximum(subtract(multiply(step, step), multiply(contour, contour)), 0))
  const swellAcross = add(multiply(acrossAlong, planeStepAlong), multiply(acrossInward, planeStepInward))
  const across = select(atLeast(swellAcross, 0), remaining, multiply(remaining, -1))

  return {
    along: add(multiply(multiply(acrossInward, -1), contour), multiply(acrossAlong, across)),
    inward: add(multiply(acrossAlong, contour), multiply(acrossInward, across)),
  }
}

/** One open edge's samples in order along it (`k h` per sample, 0 on land) and their inner neighbours'. */
export interface SurfRefractionEdgeSteps {
  step: ArrayLike<number>
  inwardStep: ArrayLike<number>
}

/** Where `surfRefractionEdgeGhosts` writes, per sample along the edge: the phase deviation and whether lit (1 or 0). */
export interface SurfRefractionEdgeGhostValues {
  phase: Float64Array
  lit: Float64Array
}

/**
 * The phase deviations beyond one open edge, the solver's ghosts: the phase along the edge integrated from where the swell
 * comes along it by the wavevector `surfRefractionEdgeWave` gives, back to the plane wave's at each sample of deep water
 * (`deepStep`, `k₀ h`), then a sample outwards; unreached past land, until deep water again. `planeStep` is the plane
 * wave's step along the edge and inwards. See docs/spike/SPIKE.md, "Surf refraction on the GPU".
 * @example
 * import { surfRefractionEdgeGhosts } from '@earthkit/water/physics'
 *
 * const edge = { step: [0.5, 0.5, 0.6], inwardStep: [0.5, 0.55, 0.6] }
 * const ghosts = { phase: new Float64Array(3), lit: new Float64Array(3) }
 * surfRefractionEdgeGhosts(edge, 0.5, { along: 0.5, inward: 0.2 }, ghosts)
 */
export const surfRefractionEdgeGhosts = (
  edge: SurfRefractionEdgeSteps,
  deepStep: number,
  planeStep: SurfRefractionEdgeVector<number>,
  ghosts: SurfRefractionEdgeGhostValues,
): void => {
  const { step } = edge
  const { phase, lit } = ghosts
  const count = step.length
  const forward = planeStep.along >= 0
  let line = 0
  let blocked = false
  let first = true

  for (let order = 0; order < count; order++) {
    const at = forward ? order : count - 1 - order
    const here = step[at]!

    if (!(here > 0)) {
      phase[at] = SURF_REFRACTION_UNREACHED
      lit[at] = 0
      blocked = true
      continue
    }

    const wave = edgeWaveAt(edge, at, planeStep)

    if (here <= deepStep * (1 + SURF_REFRACTION_DEEP_SHARE)) {
      line = 0
      blocked = false
    } else if (!first) {
      line += (forward ? 1 : -1) * (wave.along - planeStep.along)
    }

    first = false
    phase[at] = blocked ? SURF_REFRACTION_UNREACHED : line - (wave.inward - planeStep.inward)
    lit[at] = blocked ? 0 : 1
  }
}

/** The waves' wavevector at sample `at` of a water edge, from its neighbours' steps along it and inwards (land: its own). */
const edgeWaveAt = (edge: SurfRefractionEdgeSteps, at: number, planeStep: SurfRefractionEdgeVector<number>): SurfRefractionEdgeVector<number> => {
  const { step, inwardStep } = edge
  const count = step.length
  const here = step[at]!
  const before = at > 0 && step[at - 1]! > 0 ? step[at - 1]! : here
  const after = at < count - 1 && step[at + 1]! > 0 ? step[at + 1]! : here
  const inner = inwardStep[at]! > 0 ? inwardStep[at]! : here

  return surfRefractionEdgeWave(here, { along: (after - before) / 2, inward: inner - here }, planeStep, numberSurfRefractionArithmetic)
}

/** A sample is deep water, its edge ghost the plane wave's, where its `k h` exceeds `k₀ h` by at most this share. */
export const SURF_REFRACTION_DEEP_SHARE = 1e-3
