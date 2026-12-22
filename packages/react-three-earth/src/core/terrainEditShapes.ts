// The shapes of terrain edits, checked once and sampled per vertex (`TerrainEditSet`).
/**
 * Levels the ground inside a polygon to one height, easing back to the source terrain across a band around it, so there
 * is no cliff. Corners are in the edit set's local frame (see `TerrainEditSet`), in metres.
 */
export interface TerrainFlattenEdit {
  readonly type: 'flatten'
  /** The polygon's corners as `[eastMeters, northMeters]`, open or closed, in either orientation. */
  readonly ring: readonly (readonly [eastMeters: number, northMeters: number])[]
  /** The level inside the polygon, metres above the WGS84 ellipsoid (the terrain's own heights). */
  readonly heightMeters: number
  /** Width of the band outside the polygon that eases back to the source terrain, in metres. 0 for a sharp edge. */
  readonly blendWidthMeters: number
}

/**
 * Raises and lowers the ground by height deltas on a regular east-north grid, interpolated bilinearly (a terraforming
 * brush). The grid's outer ring must be 0, so the edit meets the untouched terrain.
 */
export interface TerrainHeightDeltaEdit {
  readonly type: 'heightDeltas'
  /** The grid's first value (its south-west corner) in the edit set's local frame, as `[eastMeters, northMeters]`. */
  readonly southWest: readonly [eastMeters: number, northMeters: number]
  /** Distance between neighbouring values, in metres. */
  readonly spacingMeters: number
  /** Values per row, 2 to 65 535. */
  readonly columns: number
  /** Rows, 2 to 65 535. */
  readonly rows: number
  /** `columns × rows` deltas in metres, row by row from the south. Stored as float32. */
  readonly deltasMeters: ArrayLike<number>
}

/** One terrain edit: ground levelled in a polygon, or raised and lowered by a grid. */
export type TerrainEdit = TerrainFlattenEdit | TerrainHeightDeltaEdit

/** A rectangle of an edit set's local frame, in metres. */
export interface LocalBounds {
  minimumEast: number
  minimumNorth: number
  maximumEast: number
  maximumNorth: number
}

/** A flatten checked and ready to sample; `bounds` include its blend band. */
export interface PreparedFlatten {
  readonly type: 'flatten'
  /** Corners as east, north pairs. */
  readonly ring: Float64Array
  readonly heightMeters: number
  readonly blendWidthMeters: number
  readonly bounds: LocalBounds
}

/** A delta grid checked and ready to sample. */
export interface PreparedHeightDeltas {
  readonly type: 'heightDeltas'
  readonly spacingMeters: number
  readonly columns: number
  readonly rows: number
  readonly deltasMeters: Float32Array
  readonly bounds: LocalBounds
}

export type PreparedEdit = PreparedFlatten | PreparedHeightDeltas

const MAXIMUM_GRID_SIDE = 65_535

/** Checks an edit and copies what sampling reads. Throws, stating the fix, when it is invalid. */
export const prepareEdit = (edit: TerrainEdit, index: number): PreparedEdit => {
  const where = `TerrainEditSet: edit ${index} (${edit.type})`

  return edit.type === 'flatten' ? prepareFlatten(edit, where) : prepareHeightDeltas(edit, where)
}

const prepareFlatten = (edit: TerrainFlattenEdit, where: string): PreparedFlatten => {
  const { heightMeters, blendWidthMeters } = edit

  if (!Number.isFinite(heightMeters) || !Number.isFinite(blendWidthMeters)) {
    throw new Error(`${where}: heightMeters and blendWidthMeters must be finite numbers.`)
  }

  if (blendWidthMeters < 0) throw new Error(`${where}: blendWidthMeters must be 0 or more metres.`)

  const ring = new Float64Array(edit.ring.length * 2)
  const bounds: LocalBounds = { minimumEast: Infinity, minimumNorth: Infinity, maximumEast: -Infinity, maximumNorth: -Infinity }

  for (const [corner, [east, north]] of edit.ring.entries()) {
    if (!Number.isFinite(east) || !Number.isFinite(north)) {
      throw new Error(`${where}: corner ${corner} is not a pair of finite numbers [eastMeters, northMeters].`)
    }

    ring[corner * 2] = east
    ring[corner * 2 + 1] = north
    bounds.minimumEast = Math.min(bounds.minimumEast, east - blendWidthMeters)
    bounds.minimumNorth = Math.min(bounds.minimumNorth, north - blendWidthMeters)
    bounds.maximumEast = Math.max(bounds.maximumEast, east + blendWidthMeters)
    bounds.maximumNorth = Math.max(bounds.maximumNorth, north + blendWidthMeters)
  }

  if (edit.ring.length < 3 || twiceSignedArea(ring) === 0) {
    throw new Error(
      `${where}: the ring must enclose an area: give three or more distinct corners, not all on one line and not crossing itself into a figure eight.`,
    )
  }

  return { type: 'flatten', ring, heightMeters, blendWidthMeters, bounds }
}

const isGridSide = (value: number): boolean => Number.isInteger(value) && value >= 2 && value <= MAXIMUM_GRID_SIDE

const prepareHeightDeltas = (edit: TerrainHeightDeltaEdit, where: string): PreparedHeightDeltas => {
  const { spacingMeters, columns, rows } = edit
  const [minimumEast, minimumNorth] = edit.southWest

  if (!Number.isFinite(minimumEast) || !Number.isFinite(minimumNorth) || !Number.isFinite(spacingMeters)) {
    throw new Error(`${where}: southWest and spacingMeters must be finite numbers.`)
  }

  if (spacingMeters <= 0) throw new Error(`${where}: spacingMeters must be above 0.`)

  if (!isGridSide(columns) || !isGridSide(rows) || edit.deltasMeters.length !== columns * rows) {
    throw new Error(`${where}: give columns and rows from 2 to 65 535 and exactly columns × rows deltasMeters, row by row from the south.`)
  }

  const deltasMeters = Float32Array.from(edit.deltasMeters)

  checkDeltas(deltasMeters, columns, rows, where)

  const bounds: LocalBounds = {
    minimumEast,
    minimumNorth,
    maximumEast: minimumEast + (columns - 1) * spacingMeters,
    maximumNorth: minimumNorth + (rows - 1) * spacingMeters,
  }

  return { type: 'heightDeltas', spacingMeters, columns, rows, deltasMeters, bounds }
}

const checkDeltas = (deltasMeters: Float32Array, columns: number, rows: number, where: string): void => {
  for (const [index, value] of deltasMeters.entries()) {
    if (!Number.isFinite(value)) throw new Error(`${where}: delta ${index} is not a finite number.`)

    const column = index % columns
    const row = (index - column) / columns

    if (value !== 0 && (row === 0 || row === rows - 1 || column === 0 || column === columns - 1)) {
      throw new Error(`${where}: set the outer ring of deltasMeters to 0 so the edit meets the untouched terrain without a cliff.`)
    }
  }
}

const twiceSignedArea = (ring: Float64Array): number => {
  let previousEast = ring.at(-2) ?? 0
  let previousNorth = ring.at(-1) ?? 0
  let sum = 0

  for (let corner = 0; corner < ring.length; corner += 2) {
    const east = ring[corner]!
    const north = ring[corner + 1]!

    sum += previousEast * north - east * previousNorth
    previousEast = east
    previousNorth = north
  }

  return sum
}

/**
 * 1 inside the polygon and on its edges, 0 beyond the blend band, `1 − 3t² + 2t³` across it (t: distance over width).
 *
 * @hot
 */
export const flattenWeight = ({ bounds, ring, blendWidthMeters }: PreparedFlatten, east: number, north: number): number => {
  if (east < bounds.minimumEast || east > bounds.maximumEast || north < bounds.minimumNorth || north > bounds.maximumNorth) return 0

  let inside = false
  let nearestSquared = Infinity
  let previous = ring.length - 2

  for (let corner = 0; corner < ring.length; corner += 2) {
    const currentEast = ring[corner]!
    const currentNorth = ring[corner + 1]!
    const previousEast = ring[previous]!
    const previousNorth = ring[previous + 1]!

    if (currentNorth > north !== previousNorth > north) {
      const crossingEast = currentEast + ((north - currentNorth) * (previousEast - currentEast)) / (previousNorth - currentNorth)

      if (east < crossingEast) inside = !inside
    }

    nearestSquared = Math.min(nearestSquared, edgeDistanceSquared(ring, previous, east - previousEast, north - previousNorth))
    previous = corner
  }

  if (inside || nearestSquared === 0) return 1

  if (nearestSquared >= blendWidthMeters * blendWidthMeters) return 0

  const fraction = Math.sqrt(nearestSquared) / blendWidthMeters

  return 1 - fraction * fraction * (3 - 2 * fraction)
}

/**
 * Squared distance to the ring's edge that starts at `start`, from a point given relative to that corner.
 *
 * @hot
 */
const edgeDistanceSquared = (ring: Float64Array, start: number, offsetEast: number, offsetNorth: number): number => {
  const end = start + 2 === ring.length ? 0 : start + 2
  const edgeEast = ring[end]! - ring[start]!
  const edgeNorth = ring[end + 1]! - ring[start + 1]!
  const lengthSquared = edgeEast * edgeEast + edgeNorth * edgeNorth
  const along = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, (offsetEast * edgeEast + offsetNorth * edgeNorth) / lengthSquared))
  const gapEast = offsetEast - along * edgeEast
  const gapNorth = offsetNorth - along * edgeNorth

  return gapEast * gapEast + gapNorth * gapNorth
}

/**
 * Bilinear value of the grid at a point, 0 outside it.
 *
 * @hot
 */
export const sampleDeltaGrid = (grid: PreparedHeightDeltas, east: number, north: number): number => {
  const { bounds, spacingMeters, columns, rows, deltasMeters } = grid
  const columnPosition = (east - bounds.minimumEast) / spacingMeters
  const rowPosition = (north - bounds.minimumNorth) / spacingMeters

  if (!(columnPosition >= 0 && columnPosition <= columns - 1 && rowPosition >= 0 && rowPosition <= rows - 1)) return 0

  const column = Math.min(Math.floor(columnPosition), columns - 2)
  const row = Math.min(Math.floor(rowPosition), rows - 2)
  const eastFraction = columnPosition - column
  const northFraction = rowPosition - row
  const first = row * columns + column
  const southWest = deltasMeters[first]!
  const northWest = deltasMeters[first + columns]!
  const south = southWest + (deltasMeters[first + 1]! - southWest) * eastFraction
  const northValue = northWest + (deltasMeters[first + columns + 1]! - northWest) * eastFraction

  return south + (northValue - south) * northFraction
}
