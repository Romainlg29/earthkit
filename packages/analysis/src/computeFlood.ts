import type { ElevationGrid } from './ElevationGrid.js'
import { finish } from './computeViewshed.js'

/** Where water enters the grid. The nearest sample supplies the ground height. */
export interface FloodSource {
  position: readonly [longitudeDegrees: number, latitudeDegrees: number, ...unknown[]]
}

/** One or more sources sharing a still water level. */
export interface FloodOptions {
  sources: readonly FloodSource[]
}

/** The part of the sampled terrain reached at one level. */
export interface FloodLevel {
  /** In grid order, zero where dry and NaN where the ground is unknown. */
  depthsMeters: Float32Array
  areaSquareMeters: number
  volumeCubicMeters: number
  /** Water touches the grid boundary and could flow around it. */
  reachesEdge: boolean
  /** Water touches missing ground and could continue through it. */
  reachesUnknown: boolean
}

/** How high water needs to rise to reach each sample, for a snapshot of the terrain. */
export interface FloodResult {
  /**
   * Water strictly above this height reaches the sample. NaN for missing ground, Infinity for samples cut off from all sources.
   * Treat this array as read-only. Each call to atLevel uses it.
   */
  connectingHeightsMeters: Float32Array
  /** Sampled heights in the order of the sources. */
  sources: { groundHeightMeters: number }[]
  /** Use the terrain's vertical datum. Optionally supply a separate depth array with one entry per sample to reuse its storage. */
  atLevel(levelMeters: number, depths?: Float32Array): FloodLevel
}

// The heap grows from the front and a stack from the back. Each sample enters only once, so they cannot overlap.
class FloodFront {
  protected readonly indices: Uint32Array
  protected readonly connections: Float32Array
  protected heapSize = 0
  protected stackStart: number

  constructor(connections: Float32Array) {
    this.indices = new Uint32Array(connections.length)
    this.connections = connections
    this.stackStart = connections.length
  }

  get size(): number {
    return this.heapSize + this.indices.length - this.stackStart
  }

  add(index: number, height: number, level = -Infinity): void {
    const { indices, connections } = this

    // Nothing in the heap is lower than the current water. Finish this level before taking another heap entry.
    if (height <= level) {
      connections[index] = level
      indices[--this.stackStart] = index

      return
    }

    let place = this.heapSize++

    connections[index] = height

    while (place > 0) {
      const parent = (place - 1) >> 1

      if (connections[indices[parent]!]! <= height) break

      indices[place] = indices[parent]!
      place = parent
    }

    indices[place] = index
  }

  takeLowest(): number {
    const { indices, connections } = this

    if (this.stackStart < indices.length) return indices[this.stackStart++]!

    const lowest = indices[0]!
    const last = indices[--this.heapSize]!
    let place = 0

    while (2 * place + 1 < this.heapSize) {
      let child = 2 * place + 1

      if (child + 1 < this.heapSize && connections[indices[child + 1]!]! < connections[indices[child]!]!) child++

      if (connections[last]! <= connections[indices[child]!]!) break

      indices[place] = indices[child]!
      place = child
    }

    indices[place] = last

    return lowest
  }
}

interface FloodTerrain {
  columns: number
  heights: Float32Array
  connections: Float32Array
  rowAreas: Float64Array
  edgeHeight: number
  unknownHeight: number
}

const readTerrain = function* (grid: ElevationGrid, rowsPerStep: number, steps: number): Generator<number, FloodTerrain> {
  // GridAnalysis refills the grid while the previous result can still be in use.
  const heights = grid.heights.slice()
  const connections = new Float32Array(heights.length)
  const rowAreas = new Float64Array(grid.rows)

  for (let row = 0; row < grid.rows; row++) {
    if (row > 0 && row % rowsPerStep === 0) yield row / rowsPerStep / steps

    const end = (row + 1) * grid.columns

    for (let index = row * grid.columns; index < end; index++) connections[index] = Number.isFinite(heights[index]) ? Infinity : Number.NaN

    const weight = row === 0 || row === grid.rows - 1 ? 0.5 : 1

    rowAreas[row] = weight * grid.cellMeters(row) * grid.rowMeters(row)
  }

  return { columns: grid.columns, heights, connections, rowAreas, edgeHeight: Infinity, unknownHeight: Infinity }
}

const sourceIndex = (grid: ElevationGrid, { position: [longitude, latitude] }: FloodSource): number => {
  const column = grid.columnOf(longitude)
  const row = grid.rowOf(latitude)
  const [west, south, east, north] = grid.bounds
  const last = grid.columns - 1
  // Wrapping a longitude adds or subtracts whole turns. Allow for rounding at both ends,
  // but keep the tolerance much smaller than a sample even on a very narrow grid.
  const toleranceColumns = Math.min(1e-6, (Number.EPSILON * 720 * last) / (east - west))

  if (
    !(column >= -toleranceColumns && column <= last + toleranceColumns && Number.isFinite(row)) ||
    latitude < Math.min(south, grid.latitudeAt(grid.rows - 1)) ||
    latitude > Math.max(north, grid.latitudeAt(0))
  ) {
    throw new Error('computeFlood: a source is outside the grid. Move it inside or extend the bounds.')
  }

  return Math.round(row) * grid.columns + Math.round(column)
}

const depthArray = ({ connections }: FloodTerrain, depths?: Float32Array): Float32Array => {
  if (depths === undefined) return new Float32Array(connections.length)

  if (depths.length !== connections.length || depths.buffer === connections.buffer) {
    throw new Error(`computeFlood: supply a separate depth array of length ${connections.length}.`)
  }

  return depths
}

const atLevel = (terrain: FloodTerrain, levelMeters: number, depths?: Float32Array): FloodLevel => {
  if (!Number.isFinite(levelMeters)) throw new Error('computeFlood: supply a finite water level in metres.')

  const { columns, heights, connections, rowAreas } = terrain
  const depthsMeters = depthArray(terrain, depths)
  let areaSquareMeters = 0
  let volumeCubicMeters = 0

  for (let row = 0; row < rowAreas.length; row++) {
    for (let column = 0; column < columns; column++) {
      const index = row * columns + column
      const threshold = connections[index]!

      if (!(levelMeters > threshold)) {
        depthsMeters[index] = Number.isNaN(threshold) ? Number.NaN : 0
        continue
      }

      const area = rowAreas[row]! * (column === 0 || column === columns - 1 ? 0.5 : 1)
      const depth = levelMeters - heights[index]!

      depthsMeters[index] = depth
      areaSquareMeters += area
      volumeCubicMeters += area * depth
    }
  }

  return {
    depthsMeters,
    areaSquareMeters,
    volumeCubicMeters,
    reachesEdge: levelMeters > terrain.edgeHeight,
    reachesUnknown: levelMeters > terrain.unknownHeight,
  }
}

/** Takes up to `count` samples from the front and returns how many. Kept out of the generator, where V8 ran the loop up to twice as slow. */
const advanceFlood = (terrain: FloodTerrain, front: FloodFront, count: number): number => {
  const { columns, connections, heights } = terrain
  let { edgeHeight, unknownHeight } = terrain
  let taken = 0

  // The lowest frontier comes first. Any later path to this neighbour must clear at least the same level and its own ground.
  const visit = (index: number, level: number): void => {
    const connection = connections[index]!

    if (connection === Infinity) front.add(index, heights[index]!, level)
    else if (Number.isNaN(connection) && level < unknownHeight) unknownHeight = level
  }

  for (; taken < count && front.size > 0; taken++) {
    const index = front.takeLowest()
    const level = connections[index]!
    const column = index % columns

    if (level < edgeHeight && (column === 0 || column === columns - 1 || index < columns || index >= heights.length - columns)) edgeHeight = level

    if (column > 0) visit(index - 1, level)

    if (column < columns - 1) visit(index + 1, level)

    if (index >= columns) visit(index - columns, level)

    if (index + columns < heights.length) visit(index + columns, level)
  }

  terrain.edgeHeight = edgeHeight
  terrain.unknownHeight = unknownHeight

  return taken
}

/**
 * Advance the search in batches so a terrain plugin can share the work over frames.
 *
 * @internal
 */
export const floodSteps = function* (grid: ElevationGrid, { sources }: FloodOptions): Generator<number, FloodResult> {
  if (sources.length === 0) throw new Error('computeFlood: give at least one source in the grid.')

  const sourceIndices = sources.map(source => sourceIndex(grid, source))
  const rowsPerStep = Math.max(1, Math.floor(16_384 / grid.columns))
  const setupSteps = Math.floor((grid.rows - 1) / rowsPerStep)
  const samplesPerStep = 1024
  const steps = setupSteps + grid.heights.length / samplesPerStep
  const terrain = yield* readTerrain(grid, rowsPerStep, steps)
  const { connections, heights } = terrain
  const front = new FloodFront(connections)
  const sampled = sourceIndices.map(index => {
    const groundHeightMeters = heights[index]!

    if (!Number.isFinite(groundHeightMeters)) throw new Error('computeFlood: ground unknown at a source. Load the terrain or choose a known sample.')

    if (connections[index] === Infinity) front.add(index, groundHeightMeters)

    return { groundHeightMeters }
  })

  let processed = 0

  while (front.size > 0) {
    processed += advanceFlood(terrain, front, samplesPerStep)
    if (front.size > 0) yield (setupSteps + processed / samplesPerStep) / steps
  }

  return { connectingHeightsMeters: connections, sources: sampled, atLevel: (level, depths) => atLevel(terrain, level, depths) }
}

/**
 * Where still water from the sources can reach over known ground. Paths follow rows and columns, never diagonals.
 * A basin stays dry at its spill height. Change the level on the result without reading the terrain again.
 * This estimate ignores flow, drains and time. It cannot replace a hydraulic study.
 *
 * @example
 * ```ts
 * import { computeFlood, type ElevationGrid } from '@earthkit/analysis'
 *
 * declare const grid: ElevationGrid
 *
 * const flood = computeFlood(grid, { sources: [{ position: [6.8, 45.9] }] })
 * const level = flood.atLevel(flood.sources[0]!.groundHeightMeters + 3)
 * console.log(level.areaSquareMeters, level.reachesEdge, level.reachesUnknown)
 * ```
 */
export const computeFlood = (grid: ElevationGrid, options: FloodOptions): FloodResult => finish(floodSteps(grid, options))
