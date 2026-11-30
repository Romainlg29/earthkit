/**
 * The surf's refraction: the phase of a swell coming in from open water at one direction, over the depth cache's map, as
 * the eikonal equation of geometrical optics gives it for water waves, `|∇φ| = k(h)` with `k(h)` from the linear
 * dispersion relation `ω² = g k tanh(k h)`. The crests (`φ − ω t` constant) slow where the water shallows, so they bend
 * towards the shallows: they turn to lie along the coast, wrap round headlands and fan into bays, and keep the phase the
 * swell had offshore. Its gradient's direction is the way the waves run.
 *
 * Solved by fixed-point iterations of Godunov's upwind update (the local solver of Zhao 2005's fast sweeping and of Jeong
 * & Whitaker 2008's fast iterative method, which runs it on every texel at once on the GPU), seeded by the swell's plane
 * wave `φ = k₀ d·x`: it is exact in deep water, so only the shallows and what lies beyond them need iterations, and as
 * the shallows only ever slow the waves it lies below the solution everywhere, so the iterations rise to it monotonically
 * whatever their order. The phase is kept as its deviation from that plane wave, `ψ = φ − k₀ d·x`, which stays small
 * where the phase itself grows by thousands of radians across the map.
 *
 * A second field, `lit`, says how much of the swell reaches each texel: 1 where it comes in, 0 on land, carried along the
 * rays (upwind, as the phase). In deep water the rays run straight along the swell's direction, so land casts a shadow
 * there; in the shallows they follow the phase's gradient, so the waves refracted round an island or a headland still
 * arrive. Behind an island in deep water the eikonal's front still creeps round (its viscosity solution has no shadow),
 * but no ray does: diffraction is not modelled, so the surf fades there.
 *
 * Shared by the GPU's iterations (`WaveSurfRefraction`) and the CPU's reference (`solveSurfRefraction`) through a generic
 * arithmetic, as the foam's gather weights are.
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
 */
export function surfRefractionIterations(samples: number): number {
  return Math.ceil((2 * samples) / SURF_REFRACTION_ITERATIONS_PER_FRAME) * SURF_REFRACTION_ITERATIONS_PER_FRAME
}

/** Arithmetic on a value of type T (and its booleans B): numbers on the CPU, shader nodes on the GPU. */
export interface SurfRefractionArithmetic<T, B> {
  add(value: T, other: T | number): T
  subtract(value: T, other: T | number): T
  multiply(value: T, other: T | number): T
  divide(value: T, other: T | number): T
  minimum(value: T, other: T | number): T
  maximum(value: T, other: T | number): T
  absolute(value: T): T
  squareRoot(value: T): T
  power(value: T, exponent: number): T
  hyperbolicTangent(value: T): T
  /** `value >= other`. */
  atLeast(value: T, other: T | number): B
  select(condition: B, whenTrue: T, whenFalse: T): T
}

/** `SurfRefractionArithmetic` on numbers. */
export const numberSurfRefractionArithmetic: SurfRefractionArithmetic<number, boolean> = {
  add: (value, other) => value + other,
  subtract: (value, other) => value - other,
  multiply: (value, other) => value * other,
  divide: (value, other) => value / other,
  minimum: (value, other) => Math.min(value, other),
  maximum: (value, other) => Math.max(value, other),
  absolute: value => Math.abs(value),
  squareRoot: value => Math.sqrt(value),
  power: (value, exponent) => value ** exponent,
  hyperbolicTangent: value => Math.tanh(value),
  atLeast: (value, other) => value >= other,
  select: (condition, whenTrue, whenFalse) => (condition ? whenTrue : whenFalse),
}

/**
 * The wavenumber of waves of deep-water wavenumber `deep` (`ω² / g`, rad/m) in water `depthMeters` deep, rad/m: the
 * linear dispersion relation `ω² = g k tanh(k h)` solved by Fenton & McKee's (1990) explicit approximation,
 * `k₀ / tanh((k₀ h)^¾)^⅔` (within 1.5 %), refined by two Newton steps (to about 1e-7). Exactly `k₀` in deep water (`k₀ h` from 10), `ω / √(g h)`
 * in the shallows.
 */
export function dispersionWavenumber<T, B>(deep: T, depthMeters: T, arithmetic: SurfRefractionArithmetic<T, B>): T {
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

/** `dispersionWavenumber` on numbers. */
export function dispersionWavenumberOf(deep: number, depthMeters: number): number {
  return dispersionWavenumber(deep, depthMeters, numberSurfRefractionArithmetic)
}

/**
 * How much the rays follow the phase rather than the swell's straight course, 0 to 1: 1 in the shallows, where waves
 * refract, 0 in water deeper than half the deep-water wavelength, where they do not feel the bottom.
 */
export function surfRefractionShallowness<T, B>(deep: T, depthMeters: T, arithmetic: SurfRefractionArithmetic<T, B>): T {
  const { add, subtract, multiply, minimum, maximum } = arithmetic
  // From a quarter (2π / k₀ / 4) to half the wavelength, as a smoothstep falling from 1 to 0: `h k₀ · 2/π − 1` runs 0 to 1.
  const ramp = minimum(maximum(subtract(multiply(multiply(depthMeters, deep), 2 / Math.PI), 1), 0), 1)
  return add(multiply(multiply(multiply(ramp, ramp), add(multiply(ramp, -2), 3)), -1), 1)
}

/** A sample's neighbours as one iteration reads them. */
export interface SurfRefractionNeighbours<T> {
  /** Their phase deviations (`ψ`), radians: west, east, south and north; `SURF_REFRACTION_UNREACHED` on land. */
  west: T
  east: T
  south: T
  north: T
  /** How much of the swell reaches them (`lit`), 0 to 1: 0 on land. */
  westLit: T
  eastLit: T
  southLit: T
  northLit: T
}

/** What stays the same through a solve: the sample's own wavenumber and the swell's. */
export interface SurfRefractionSample<T> {
  /** The wavenumber at the sample times the sample's size (`k h`), radians. */
  step: T
  /** `surfRefractionShallowness` at the sample. */
  shallowness: T
  /** The swell's plane wave's phase step from one sample to the next, `k₀ h d`, radians, east and north. */
  planeStepX: T | number
  planeStepY: T | number
  /** The swell's direction (where it runs to), unit, east and north. */
  directionX: T | number
  directionY: T | number
}

/**
 * One iteration at a sample over water: Godunov's upwind update of the eikonal, `ψ`, and the share of the swell carried
 * along its ray, `lit`. The neighbours' phases are taken relative to this sample's plane wave; the smaller of each pair
 * is the upwind one, and the two-sided solution holds where both axes are upwind within a step of each other (the front
 * crosses the sample at a slant), the one-sided otherwise. A plane wave over deep water is exact under it, at any angle.
 */
export function surfRefractionUpdate<T, B>(neighbours: SurfRefractionNeighbours<T>, sample: SurfRefractionSample<T>, arithmetic: SurfRefractionArithmetic<T, B>): { phase: T; lit: T } {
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
  const twoSided = multiply(add(add(alongX, alongY), squareRoot(maximum(subtract(multiply(multiply(step, step), 2), multiply(difference, difference)), 0))), 0.5)
  const phase = minimum(select(atLeast(absolute(difference), step), oneSided, twoSided), SURF_REFRACTION_UNREACHED)
  // The phase's gradient by the same upwind differences (times the sample's size): the way the waves run here.
  const fromWest = atLeast(east, west)
  const fromSouth = atLeast(north, south)
  const rise = (upwind: T) => maximum(subtract(phase, upwind), 0)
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
 */
export function upwindTransport<T, B>(rayX: T, rayY: T, neighbours: SurfRefractionNeighbours<T>, arithmetic: SurfRefractionArithmetic<T, B>): T {
  const { add, multiply, divide, absolute, atLeast, select } = arithmetic
  const weightX = absolute(rayX)
  const weightY = absolute(rayY)
  const litX = select(atLeast(rayX, 0), neighbours.westLit, neighbours.eastLit)
  const litY = select(atLeast(rayY, 0), neighbours.southLit, neighbours.northLit)
  return divide(add(multiply(litX, weightX), multiply(litY, weightY)), add(add(weightX, weightY), 1e-9))
}

/**
 * The way the waves run at a reached sample, unit (east, north): the phase's gradient by central differences where both
 * neighbours of an axis are reached, one-sided where one is, the swell's plane wave included. `here` and the neighbours
 * are phase deviations; `planeStepX`, `planeStepY` the plane wave's step (`k₀ h d`).
 */
export function surfRefractionDirection<T, B>(here: T, neighbours: Pick<SurfRefractionNeighbours<T>, 'west' | 'east' | 'south' | 'north'>, planeStepX: T | number, planeStepY: T | number, arithmetic: SurfRefractionArithmetic<T, B>): [T, T] {
  const { add, subtract, multiply, divide, maximum, squareRoot, atLeast, select } = arithmetic
  const reached = (value: T) => atLeast(multiply(value, -1), -SURF_REFRACTION_UNREACHED / 2)
  const axis = (before: T, after: T, planeStep: T | number) => {
    const backward = subtract(here, subtract(before, planeStep))
    const forward = subtract(add(after, planeStep), here)
    return select(reached(before), select(reached(after), multiply(add(backward, forward), 0.5), backward), select(reached(after), forward, multiply(here, 0)))
  }
  const x = axis(neighbours.west, neighbours.east, planeStepX)
  const y = axis(neighbours.south, neighbours.north, planeStepY)
  const length = maximum(squareRoot(add(multiply(x, x), multiply(y, y))), 1e-9)
  return [divide(x, length), divide(y, length)]
}

/** A map for `solveSurfRefraction`: depths per sample, rows from the south, columns from the west. */
export interface SurfRefractionGrid {
  columns: number
  rows: number
  /** A sample's size, metres. */
  sampleMeters: number
  /** The water's depth per sample, metres (row-major); land where not above 0. */
  depthMeters: ArrayLike<number>
  /** The swell's deep-water wavenumber, rad/m (`deepWavenumber(period)`). */
  deepWavenumber: number
  /** The way the swell runs (unit, east and north). */
  directionX: number
  directionY: number
}

export interface SurfRefractionSolution {
  /** The phase's deviation from the plane wave `k₀ d·x` (x from the centre of the south-west sample), radians. */
  phase: Float64Array
  /** How much of the swell reaches each sample, 0 to 1. */
  lit: Float64Array
  /** The way the waves run, unit (0 on land). */
  directionX: Float64Array
  directionY: Float64Array
  /** Iterations (or sweeps) run. */
  iterations: number
}

/**
 * What lies beyond each edge of the map, for the solver: the swell's own plane wave beyond an edge it comes in over or
 * runs along (open water assumed there), nothing (land) beyond the ones it leaves by, whose values would otherwise run
 * back against it. West, east, south, north; phase deviation (0 or unreached) and lit (1 or 0).
 */
export function surfRefractionGhosts(directionX: number, directionY: number): { phase: [number, number, number, number]; lit: [number, number, number, number] } {
  // The inward normals: east, west, north, south. The swell enters where it runs along one.
  const open = [directionX >= 0, directionX <= 0, directionY >= 0, directionY <= 0]
  return {
    phase: open.map(entering => (entering ? 0 : SURF_REFRACTION_UNREACHED)) as [number, number, number, number],
    lit: open.map(entering => (entering ? 1 : 0)) as [number, number, number, number],
  }
}

/**
 * The CPU's reference solve on a small map: the same update as the GPU's (`surfRefractionUpdate`), in place. `'sweeps'`
 * runs Zhao's (2005) fast sweeping (Gauss–Seidel in the four diagonal orders) until nothing changes by more than
 * `tolerance`; `'jacobi'` runs `iterations` simultaneous updates, as the GPU's dispatches do at worst (its in-place
 * updates only converge faster).
 */
export function solveSurfRefraction(grid: SurfRefractionGrid, { ordering = 'sweeps', iterations = 400, tolerance = 1e-10 }: { ordering?: 'sweeps' | 'jacobi'; iterations?: number; tolerance?: number } = {}): SurfRefractionSolution {
  const { columns, rows, sampleMeters, depthMeters, deepWavenumber, directionX, directionY } = grid
  const count = columns * rows
  const arithmetic = numberSurfRefractionArithmetic
  const step = new Float64Array(count)
  const shallowness = new Float64Array(count)
  const water = new Uint8Array(count)
  const phase = new Float64Array(count)
  const lit = new Float64Array(count)
  for (let index = 0; index < count; index++) {
    const depth = depthMeters[index]!
    water[index] = depth > 0 ? 1 : 0
    step[index] = dispersionWavenumberOf(deepWavenumber, depth) * sampleMeters
    shallowness[index] = surfRefractionShallowness(deepWavenumber, depth, arithmetic)
    phase[index] = water[index] ? 0 : SURF_REFRACTION_UNREACHED
  }
  const ghosts = surfRefractionGhosts(directionX, directionY)
  const planeStepX = deepWavenumber * sampleMeters * directionX
  const planeStepY = deepWavenumber * sampleMeters * directionY
  const neighbours: SurfRefractionNeighbours<number> = { west: 0, east: 0, south: 0, north: 0, westLit: 0, eastLit: 0, southLit: 0, northLit: 0 }
  const gather = (source: Float64Array, sourceLit: Float64Array, column: number, row: number) => {
    const at = row * columns + column
    neighbours.west = column > 0 ? source[at - 1]! : ghosts.phase[0]
    neighbours.east = column < columns - 1 ? source[at + 1]! : ghosts.phase[1]
    neighbours.south = row > 0 ? source[at - columns]! : ghosts.phase[2]
    neighbours.north = row < rows - 1 ? source[at + columns]! : ghosts.phase[3]
    neighbours.westLit = column > 0 ? sourceLit[at - 1]! : ghosts.lit[0]
    neighbours.eastLit = column < columns - 1 ? sourceLit[at + 1]! : ghosts.lit[1]
    neighbours.southLit = row > 0 ? sourceLit[at - columns]! : ghosts.lit[2]
    neighbours.northLit = row < rows - 1 ? sourceLit[at + columns]! : ghosts.lit[3]
    return neighbours
  }
  const sample: SurfRefractionSample<number> = { step: 0, shallowness: 0, planeStepX, planeStepY, directionX, directionY }
  const update = (source: Float64Array, sourceLit: Float64Array, column: number, row: number, targetPhase: Float64Array, targetLit: Float64Array): number => {
    const at = row * columns + column
    if (!water[at]) return 0
    sample.step = step[at]!
    sample.shallowness = shallowness[at]!
    const next = surfRefractionUpdate(gather(source, sourceLit, column, row), sample, arithmetic)
    const change = Math.max(Math.abs(next.phase - phase[at]!), Math.abs(next.lit - lit[at]!))
    targetPhase[at] = next.phase
    targetLit[at] = next.lit
    return change
  }
  let run = 0
  if (ordering === 'jacobi') {
    const nextPhase = new Float64Array(phase)
    const nextLit = new Float64Array(lit)
    for (; run < iterations; run++) {
      for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) update(phase, lit, column, row, nextPhase, nextLit)
      phase.set(nextPhase)
      lit.set(nextLit)
    }
  } else {
    for (; run < iterations; run++) {
      let largest = 0
      const eastward = run % 2 === 0
      const northward = run % 4 < 2
      for (let r = 0; r < rows; r++) {
        const row = northward ? r : rows - 1 - r
        for (let c = 0; c < columns; c++) {
          const column = eastward ? c : columns - 1 - c
          largest = Math.max(largest, update(phase, lit, column, row, phase, lit))
        }
      }
      if (largest <= tolerance && run >= 3) {
        run++
        break
      }
    }
  }
  const outX = new Float64Array(count)
  const outY = new Float64Array(count)
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const at = row * columns + column
      if (!water[at] || phase[at]! >= SURF_REFRACTION_UNREACHED / 2) continue
      const [x, y] = surfRefractionDirection(phase[at]!, gather(phase, lit, column, row), planeStepX, planeStepY, arithmetic)
      outX[at] = x
      outY[at] = y
    }
  }
  return { phase, lit, directionX: outX, directionY: outY, iterations: run }
}

