import {
  dispersionWavenumberOf,
  numberSurfRefractionArithmetic,
  SURF_REFRACTION_UNREACHED,
  surfRefractionDirection,
  surfRefractionEdgeGhosts,
  surfRefractionOpenEdges,
  surfRefractionShallowness,
  surfRefractionUpdate,
  type SurfRefractionNeighbours,
  type SurfRefractionSample,
} from './surfRefraction.js'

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
  /** East component of the way the swell runs. */
  directionX: number
  /** North component of the way the swell runs. */
  directionY: number
}

/** What `solveSurfRefraction` returns, per sample (row-major, rows from the south). */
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
 * The CPU's reference solve on a small map: the same update as the GPU's (`surfRefractionUpdate`), in place. `'sweeps'`
 * runs Zhao's (2005) fast sweeping (Gauss–Seidel in the four diagonal orders) until nothing changes by more than
 * `tolerance`; `'jacobi'` runs `iterations` simultaneous updates, as the GPU's dispatches do at worst (its in-place
 * updates only converge faster).
 * @example
 * import { deepWavenumber, solveSurfRefraction } from '@earthkit/water/physics'
 *
 * // A 16 by 16 map of 100 m samples whose water shoals from 30 m in the west to 2 m in the east.
 * const depthMeters = Array.from({ length: 16 * 16 }, (_, index) => 30 - (28 * (index % 16)) / 15)
 * const solution = solveSurfRefraction({
 *   columns: 16,
 *   rows: 16,
 *   sampleMeters: 100,
 *   depthMeters,
 *   deepWavenumber: deepWavenumber(10),
 *   directionX: 1,
 *   directionY: 0,
 * })
 */
export const solveSurfRefraction = (
  grid: SurfRefractionGrid,
  { ordering = 'sweeps', iterations = 400, tolerance = 1e-10 }: { ordering?: 'sweeps' | 'jacobi'; iterations?: number; tolerance?: number } = {},
): SurfRefractionSolution => {
  const state = prepareSolve(grid)

  solveEdgeGhosts(grid, state)
  const run = ordering === 'jacobi' ? runJacobi(state, iterations) : runSweeps(state, iterations, tolerance)
  const { directionX, directionY } = solveDirections(state)

  return { phase: state.phase, lit: state.lit, directionX, directionY, iterations: run }
}

/** What the CPU's solve keeps: the map's size, per sample its water, `k h`, shallowness, phase and lit, and the ghosts. */
interface SurfRefractionSolveState {
  columns: number
  rows: number
  water: Uint8Array
  step: Float64Array
  shallowness: Float64Array
  phase: Float64Array
  lit: Float64Array
  /** Beyond the west, east, south and north edges, per sample along each (rows for west and east, columns for the others). */
  ghostPhase: Float64Array[]
  ghostLit: Float64Array[]
  neighbours: SurfRefractionNeighbours<number>
  sample: SurfRefractionSample<number>
}

/** The phases and lits an update reads and the ones it writes (the same in place, for the sweeps). */
interface SurfRefractionBuffers {
  sourcePhase: Float64Array
  sourceLit: Float64Array
  targetPhase: Float64Array
  targetLit: Float64Array
}

/** The solve's per-sample constants and starting phases, from the grid. */
const prepareSolve = (grid: SurfRefractionGrid): SurfRefractionSolveState => {
  const { columns, rows, sampleMeters, depthMeters, deepWavenumber, directionX, directionY } = grid
  const count = columns * rows
  const step = new Float64Array(count)
  const shallowness = new Float64Array(count)
  const water = new Uint8Array(count)
  const phase = new Float64Array(count)

  for (let index = 0; index < count; index++) {
    const depth = depthMeters[index]!

    water[index] = depth > 0 ? 1 : 0
    step[index] = dispersionWavenumberOf(deepWavenumber, depth) * sampleMeters
    shallowness[index] = surfRefractionShallowness(deepWavenumber, depth, numberSurfRefractionArithmetic)
    phase[index] = water[index] === 1 ? 0 : SURF_REFRACTION_UNREACHED
  }

  const planeStepX = deepWavenumber * sampleMeters * directionX
  const planeStepY = deepWavenumber * sampleMeters * directionY
  const edgeLength = [rows, rows, columns, columns]

  return {
    columns,
    rows,
    water,
    step,
    shallowness,
    phase,
    lit: new Float64Array(count),
    ghostPhase: edgeLength.map(length => new Float64Array(length).fill(SURF_REFRACTION_UNREACHED)),
    ghostLit: edgeLength.map(length => new Float64Array(length)),
    neighbours: { west: 0, east: 0, south: 0, north: 0, westLit: 0, eastLit: 0, southLit: 0, northLit: 0 },
    sample: { step: 0, shallowness: 0, planeStepX, planeStepY, directionX, directionY },
  }
}

/** A sample's `k h` where it is water, 0 on land. */
const waterStep = (state: SurfRefractionSolveState, column: number, row: number): number => {
  const at = row * state.columns + column

  return state.water[at] === 1 ? state.step[at]! : 0
}

/** The ghosts beyond each edge the swell comes in over or runs along (`surfRefractionOpenEdges`). */
const solveEdgeGhosts = (grid: SurfRefractionGrid, state: SurfRefractionSolveState): void => {
  const { columns, rows, sample } = state
  const { planeStepX, planeStepY } = sample
  const open = surfRefractionOpenEdges(grid.directionX, grid.directionY)

  for (let side = 0; side < 4; side++) {
    if (!open[side]!) continue

    const vertical = side < 2
    const length = vertical ? rows : columns
    const outer = [0, columns - 1, 0, rows - 1][side]!
    const inner = [Math.min(1, columns - 1), Math.max(columns - 2, 0), Math.min(1, rows - 1), Math.max(rows - 2, 0)][side]!
    const at = (across: number, along: number) => (vertical ? waterStep(state, across, along) : waterStep(state, along, across))
    const steps = new Float64Array(length)
    const innerSteps = new Float64Array(length)

    for (let index = 0; index < length; index++) {
      steps[index] = at(outer, index)
      innerSteps[index] = at(inner, index)
    }

    const inwardSign = side % 2 === 0 ? 1 : -1
    const planeStep = vertical ? { along: planeStepY, inward: inwardSign * planeStepX } : { along: planeStepX, inward: inwardSign * planeStepY }

    surfRefractionEdgeGhosts({ step: steps, inwardStep: innerSteps }, grid.deepWavenumber * grid.sampleMeters, planeStep, {
      phase: state.ghostPhase[side]!,
      lit: state.ghostLit[side]!,
    })
  }
}

/** A sample's neighbours from `source` and `sourceLit`, the ghosts beyond the map's edges, into the state's scratch. */
const gatherNeighbours = (state: SurfRefractionSolveState, source: Float64Array, sourceLit: Float64Array, at: number): SurfRefractionNeighbours<number> => {
  const { columns, rows, ghostPhase, ghostLit, neighbours } = state
  const column = at % columns
  const row = (at - column) / columns

  neighbours.west = column > 0 ? source[at - 1]! : ghostPhase[0]![row]!
  neighbours.east = column < columns - 1 ? source[at + 1]! : ghostPhase[1]![row]!
  neighbours.south = row > 0 ? source[at - columns]! : ghostPhase[2]![column]!
  neighbours.north = row < rows - 1 ? source[at + columns]! : ghostPhase[3]![column]!
  neighbours.westLit = column > 0 ? sourceLit[at - 1]! : ghostLit[0]![row]!
  neighbours.eastLit = column < columns - 1 ? sourceLit[at + 1]! : ghostLit[1]![row]!
  neighbours.southLit = row > 0 ? sourceLit[at - columns]! : ghostLit[2]![column]!
  neighbours.northLit = row < rows - 1 ? sourceLit[at + columns]! : ghostLit[3]![column]!

  return neighbours
}

/** Updates one sample from `buffers`' sources into its targets; returns how much it changed (0 on land). */
const updateSample = (state: SurfRefractionSolveState, at: number, buffers: SurfRefractionBuffers): number => {
  if (state.water[at] !== 1) return 0

  const { sample } = state

  sample.step = state.step[at]!
  sample.shallowness = state.shallowness[at]!
  const next = surfRefractionUpdate(gatherNeighbours(state, buffers.sourcePhase, buffers.sourceLit, at), sample, numberSurfRefractionArithmetic)
  const change = Math.max(Math.abs(next.phase - state.phase[at]!), Math.abs(next.lit - state.lit[at]!))

  buffers.targetPhase[at] = next.phase
  buffers.targetLit[at] = next.lit

  return change
}

/** `iterations` simultaneous updates; returns the iterations run. */
const runJacobi = (state: SurfRefractionSolveState, iterations: number): number => {
  const { phase, lit, columns, rows } = state
  const buffers: SurfRefractionBuffers = { sourcePhase: phase, sourceLit: lit, targetPhase: new Float64Array(phase), targetLit: new Float64Array(lit) }
  let run = 0

  for (; run < iterations; run++) {
    for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) updateSample(state, row * columns + column, buffers)

    phase.set(buffers.targetPhase)
    lit.set(buffers.targetLit)
  }

  return run
}

/** Zhao's fast sweeping, in place, in the four diagonal orders until nothing changes by more than `tolerance`. */
const runSweeps = (state: SurfRefractionSolveState, iterations: number, tolerance: number): number => {
  const { phase, lit } = state
  const buffers: SurfRefractionBuffers = { sourcePhase: phase, sourceLit: lit, targetPhase: phase, targetLit: lit }
  let run = 0

  for (; run < iterations; run++) {
    const largest = sweep(state, run, buffers)

    if (largest <= tolerance && run >= 3) {
      run++
      break
    }
  }

  return run
}

/** One sweep, in the diagonal order of `run`; returns the largest change. */
const sweep = (state: SurfRefractionSolveState, run: number, buffers: SurfRefractionBuffers): number => {
  const { columns, rows } = state
  const eastward = run % 2 === 0
  const northward = run % 4 < 2
  let largest = 0

  for (let rowOrder = 0; rowOrder < rows; rowOrder++) {
    const row = northward ? rowOrder : rows - 1 - rowOrder

    for (let columnOrder = 0; columnOrder < columns; columnOrder++) {
      const column = eastward ? columnOrder : columns - 1 - columnOrder

      largest = Math.max(largest, updateSample(state, row * columns + column, buffers))
    }
  }

  return largest
}

/** The way the waves run at each reached sample of water (`surfRefractionDirection`), 0 elsewhere. */
const solveDirections = (state: SurfRefractionSolveState): { directionX: Float64Array; directionY: Float64Array } => {
  const { phase, lit, water, sample } = state
  const count = phase.length
  const directionX = new Float64Array(count)
  const directionY = new Float64Array(count)

  for (let at = 0; at < count; at++) {
    if (water[at] !== 1 || phase[at]! >= SURF_REFRACTION_UNREACHED / 2) continue

    const [x, y] = surfRefractionDirection(phase[at]!, gatherNeighbours(state, phase, lit, at), sample, numberSurfRefractionArithmetic)

    directionX[at] = x
    directionY[at] = y
  }

  return { directionX, directionY }
}
