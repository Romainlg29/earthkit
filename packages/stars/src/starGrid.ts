import { Vector3 } from 'three'

/**
 * The sky split into cells for the per-pixel lookup: the six faces of a cube, each warped equi-angularly (equal steps of
 * angle, not of its tangent, so cells keep nearly equal solid angles) into `cellsPerFace` × `cellsPerFace` cells. Each
 * cell lists the stars whose image may reach it: those inside it, and those within `marginRadians` of its edge. Cell
 * `face × n² + row × n + column` lists `records[starts[cell]]` onwards, `counts[cell]` of them.
 */
export interface StarGrid {
  readonly cellsPerFace: number
  readonly marginRadians: number
  /** For each cell, the first of its records. */
  readonly starts: Uint32Array
  /** For each cell, how many records it has. */
  readonly counts: Uint32Array
  /** The star (catalogue index) of each record, cell after cell. */
  readonly records: Uint32Array
  /** The most records of any cell. */
  readonly largestCount: number
}

/**
 * The cell a unit direction falls in, as the shader finds it: the face of its largest component (+x, −x, +y, −y, +z, −z
 * are 0 to 5), and the face's two other components over it, warped by atan.
 *
 * @internal
 */
export const getStarCell = (x: number, y: number, z: number, cellsPerFace: number): number => {
  const absoluteX = Math.abs(x)
  const absoluteY = Math.abs(y)
  const absoluteZ = Math.abs(z)
  let face: number
  let across: number
  let down: number
  let major: number

  if (absoluteX >= absoluteY && absoluteX >= absoluteZ) {
    face = x >= 0 ? 0 : 1
    across = y
    down = z
    major = absoluteX
  } else if (absoluteY >= absoluteZ) {
    face = y >= 0 ? 2 : 3
    across = x
    down = z
    major = absoluteY
  } else {
    face = z >= 0 ? 4 : 5
    across = x
    down = y
    major = absoluteZ
  }

  const column = toCellCoordinate(across / major, cellsPerFace)
  const row = toCellCoordinate(down / major, cellsPerFace)

  return (face * cellsPerFace + row) * cellsPerFace + column
}

const toCellCoordinate = (tangent: number, cellsPerFace: number): number => {
  const warped = Math.atan(tangent) * (4 / Math.PI)

  return Math.min(Math.max(Math.floor((warped * 0.5 + 0.5) * cellsPerFace), 0), cellsPerFace - 1)
}

/** Points on the margin's circle around each star at which its cells are looked for. */
const MARGIN_SAMPLES = 16
/** The cells one star may land in: its own and one per sample. */
const CELLS_PER_STAR = MARGIN_SAMPLES + 1

const sideScratch = /*#__PURE__*/ new Vector3()
const upScratch = /*#__PURE__*/ new Vector3()
const starScratch = /*#__PURE__*/ new Vector3()

/**
 * Bins unit directions (x, y, z per star) into a `StarGrid`. Each star goes to its own cell and to every cell that a
 * point at `marginRadians` from it falls in, so a pixel's cell holds every star whose image (narrower than the margin)
 * reaches it. The margin must stay under half a cell (the samples on the polygon round its circle then miss at most a sliver at its rim, where an image is under 1 % of its peak). A cell lists its
 * stars in `order` (the stars' indices; default: as given).
 *
 * @internal
 */
export const buildStarGrid = (directions: Float32Array, cellsPerFace: number, marginRadians: number, order?: Uint32Array): StarGrid => {
  const starCount = directions.length / 3
  const cellCount = 6 * cellsPerFace * cellsPerFace
  // Each star's distinct cells, −1 past them: two passes over typed arrays, not a list per cell (98 304 of them).
  const starCells = new Int32Array(starCount * CELLS_PER_STAR).fill(-1)
  const counts = new Uint32Array(cellCount)
  // Samples on the polygon around the circle, so the straight edges between them stay outside it.
  const sampleRadians = marginRadians / Math.cos(Math.PI / MARGIN_SAMPLES)

  for (let star = 0; star < starCount; star++) {
    findStarCells(
      starScratch.fromArray(directions, star * 3).normalize(),
      sampleRadians,
      cellsPerFace,
      starCells.subarray(star * CELLS_PER_STAR, (star + 1) * CELLS_PER_STAR),
    )
    for (let entry = star * CELLS_PER_STAR; entry < (star + 1) * CELLS_PER_STAR && starCells[entry]! >= 0; entry++) counts[starCells[entry]!]!++
  }

  const starts = new Uint32Array(cellCount)
  let total = 0
  let largestCount = 0

  for (let cell = 0; cell < cellCount; cell++) {
    starts[cell] = total
    total += counts[cell]!
    largestCount = Math.max(largestCount, counts[cell]!)
  }

  const records = new Uint32Array(total)
  const filled = new Uint32Array(cellCount)

  for (let position = 0; position < starCount; position++) {
    const star = order === undefined ? position : order[position]!

    for (let entry = star * CELLS_PER_STAR; entry < (star + 1) * CELLS_PER_STAR && starCells[entry]! >= 0; entry++) {
      const cell = starCells[entry]!

      records[starts[cell]! + filled[cell]!] = star
      filled[cell]!++
    }
  }

  return { cellsPerFace, marginRadians, starts, counts, records, largestCount }
}

/** Writes the distinct cells of a star and of the samples around it into `cells`, the star's `CELLS_PER_STAR` entries. */
const findStarCells = (direction: Vector3, sampleRadians: number, cellsPerFace: number, cells: Int32Array): void => {
  // Two directions across the star, to walk the circle around it.
  const reference = Math.abs(direction.z) < 0.9 ? upScratch.set(0, 0, 1) : upScratch.set(1, 0, 0)
  const side = sideScratch.crossVectors(direction, reference).normalize()
  const up = upScratch.crossVectors(side, direction)
  const cosine = Math.cos(sampleRadians)
  const sine = Math.sin(sampleRadians)
  let found = 0

  for (let sample = -1; sample < MARGIN_SAMPLES; sample++) {
    const angle = (sample / MARGIN_SAMPLES) * 2 * Math.PI
    const along = sample < 0 ? 1 : cosine
    const sideways = sample < 0 ? 0 : Math.cos(angle) * sine
    const upwards = sample < 0 ? 0 : Math.sin(angle) * sine
    const cell = getStarCell(
      direction.x * along + side.x * sideways + up.x * upwards,
      direction.y * along + side.y * sideways + up.y * upwards,
      direction.z * along + side.z * sideways + up.z * upwards,
      cellsPerFace,
    )

    // Past `found` the cells are −1, never a cell.
    if (cells.includes(cell)) continue

    cells[found] = cell
    found++
  }
}
