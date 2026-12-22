import type { ElevationGrid } from './ElevationGrid.js'
import { DEFAULT_REFRACTION, effectiveRadiusMeters } from './computeLineOfSight.js'

/** What a cell of a viewshed holds. */
export const VIEWSHED_HIDDEN = 0
/** The observer sees it. */
export const VIEWSHED_VISIBLE = 1
/** The ground there, or on the way, is not known, or it lies out of reach. */
export const VIEWSHED_UNKNOWN = 2

/** What `computeViewshed` is asked. */
export interface ViewshedOptions {
  /** Where the observer stands. */
  observer: readonly [longitudeDegrees: number, latitudeDegrees: number, ...unknown[]]
  /** The observer's eyes above the ground. Default: 1.7. */
  observerHeightMeters?: number
  /** How tall what is looked for stands above the ground: 0 for the ground itself, 1.7 for a person. Default: 0. */
  targetHeightMeters?: number
  /** How far the observer sees. Default: to the edge of the grid. */
  radiusMeters?: number
  /** Default: `DEFAULT_REFRACTION`, 0.13. */
  refraction?: number
}

/** What an observer sees of a grid. */
export interface ViewshedResult {
  /** One of `VIEWSHED_HIDDEN`, `VIEWSHED_VISIBLE` and `VIEWSHED_UNKNOWN` per point of the grid, in its order. */
  cells: Uint8Array
  /** The share of the known cells within reach that are seen. */
  visibleShare: number
  visibleAreaSquareMeters: number
}

/** A ray's steps are this share of a cell. */
const STEP_CELLS = 0.7

/** What one viewshed reads for every ray. */
interface Sweep {
  grid: ElevationGrid
  cells: Uint8Array
  column: number
  row: number
  eyeMeters: number
  targetHeightMeters: number
  radiusMeters: number
  cellMeters: number
  curveMeters: number
}

/** Goes out from the observer to a cell on the edge, keeping the steepest look up so far: what lies below it is hidden. @hot */
const sweepRay = (sweep: Sweep, toColumn: number, toRow: number): void => {
  const { grid, cells, column, row, eyeMeters, targetHeightMeters, cellMeters, curveMeters } = sweep
  const columnsAway = toColumn - column
  const rowsAway = toRow - row
  const length = Math.sqrt(columnsAway * columnsAway + rowsAway * rowsAway)
  const steps = Math.ceil(length / STEP_CELLS)
  let steepest = -Infinity

  for (let step = 1; step <= steps; step++) {
    const share = step / steps
    const distance = share * length * cellMeters

    if (distance > sweep.radiusMeters) return

    const atColumn = column + columnsAway * share
    const atRow = row + rowsAway * share
    const ground = grid.heightAtCell(atColumn, atRow)

    // Nothing is known of what lies beyond a gap.
    if (Number.isNaN(ground)) return

    const drop = (distance * distance) / curveMeters
    const slope = (ground - drop - eyeMeters) / distance
    const index = Math.round(atRow) * grid.columns + Math.round(atColumn)
    const seen = (ground + targetHeightMeters - drop - eyeMeters) / distance >= steepest

    // Several rays pass a cell: it is seen when one of them sees it.
    if (seen) cells[index] = VIEWSHED_VISIBLE
    else if (cells[index] === VIEWSHED_UNKNOWN) cells[index] = VIEWSHED_HIDDEN

    if (slope > steepest) steepest = slope
  }
}

/**
 * The part of a viewshed that takes long, a ray per edge cell at a time: iterate it, then read its return value.
 *
 * @internal
 */
// oxlint-disable-next-line func-style -- a generator has no arrow form
export function* viewshedSteps(grid: ElevationGrid, options: ViewshedOptions): Generator<number, ViewshedResult> {
  const { observer, observerHeightMeters = 1.7, targetHeightMeters = 0, radiusMeters = Infinity, refraction = DEFAULT_REFRACTION } = options
  const { columns, rows } = grid
  const column = grid.columnOf(observer[0])
  const row = grid.rowOf(observer[1])
  const ground = grid.heightAtCell(column, row)

  if (Number.isNaN(ground)) {
    throw new Error('computeViewshed: the ground under the observer is not known; put the observer inside the grid, where terrain is loaded.')
  }

  const sweep: Sweep = {
    grid,
    cells: new Uint8Array(columns * rows).fill(VIEWSHED_UNKNOWN),
    column,
    row,
    eyeMeters: ground + observerHeightMeters,
    targetHeightMeters,
    radiusMeters,
    cellMeters: grid.cellMeters(Math.round(row)),
    curveMeters: 2 * effectiveRadiusMeters(refraction),
  }

  sweep.cells[Math.round(row) * columns + Math.round(column)] = VIEWSHED_VISIBLE
  const edges = 2 * (columns + rows)

  for (let index = 0; index < columns; index++) {
    sweepRay(sweep, index, 0)
    sweepRay(sweep, index, rows - 1)
    yield (index * 2) / edges
  }

  for (let index = 0; index < rows; index++) {
    sweepRay(sweep, 0, index)
    sweepRay(sweep, columns - 1, index)
    yield (columns * 2 + index * 2) / edges
  }

  return summarize(grid, sweep.cells)
}

const summarize = (grid: ElevationGrid, cells: Uint8Array): ViewshedResult => {
  let known = 0
  let visible = 0
  let visibleAreaSquareMeters = 0

  for (let row = 0; row < grid.rows; row++) {
    const cellArea = grid.cellMeters(row) * grid.rowMeters(row)

    for (let column = 0; column < grid.columns; column++) {
      const cell = cells[row * grid.columns + column]

      if (cell !== VIEWSHED_UNKNOWN) known++

      if (cell !== VIEWSHED_VISIBLE) continue

      visible++
      visibleAreaSquareMeters += cellArea
    }
  }

  return { cells, visibleShare: known === 0 ? 0 : visible / known, visibleAreaSquareMeters }
}

/**
 * Runs a generator to its end.
 *
 * @internal
 */
export const finish = <Result>(steps: Generator<number, Result>): Result => {
  for (;;) {
    const { done, value } = steps.next()

    if (done === true) return value
  }
}

/**
 * What can be seen from a place: which cells of a grid are in view, over the terrain, with the Earth's curve and the
 * bending of light. A grid of 256 × 256 takes some tens of milliseconds; the `Viewshed` plugin spreads it over frames.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { boundsAround, computeViewshed, createTerrainHeightQuery, ElevationGrid } from '@earthkit/analysis'
 *
 * declare const earth: Earth
 *
 * const grid = new ElevationGrid({ bounds: boundsAround([6.86, 45.83], 8000), columns: 256, rows: 256 })
 * grid.sample(createTerrainHeightQuery(earth))
 * const { visibleShare } = computeViewshed(grid, { observer: [6.86, 45.83], observerHeightMeters: 20 })
 * console.log(`${Math.round(visibleShare * 100)} % in view`)
 * ```
 */
export const computeViewshed = (grid: ElevationGrid, options: ViewshedOptions): ViewshedResult => finish(viewshedSteps(grid, options))
