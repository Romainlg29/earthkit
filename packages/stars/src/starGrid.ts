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

const sideScratch = /*#__PURE__*/ new Vector3()
const upScratch = /*#__PURE__*/ new Vector3()
const starScratch = /*#__PURE__*/ new Vector3()

/**
 * Bins unit directions (x, y, z per star) into a `StarGrid`. Each star goes to its own cell and to every cell that a
 * point at `marginRadians` from it falls in, so a pixel's cell holds every star whose image (narrower than the margin)
 * reaches it. The margin must stay under half a cell (the samples on its circle then miss none of them).
 *
 * @internal
 */
export const buildStarGrid = (directions: Float32Array, cellsPerFace: number, marginRadians: number): StarGrid => {
  const starCount = directions.length / 3
  const cellCount = 6 * cellsPerFace * cellsPerFace
  const lists: number[][] = []
  const seen = new Set<number>()

  for (let cell = 0; cell < cellCount; cell++) lists.push([])

  const cosineMargin = Math.cos(marginRadians)
  const sineMargin = Math.sin(marginRadians)

  for (let star = 0; star < starCount; star++) {
    const direction = starScratch.fromArray(directions, star * 3).normalize()
    // Two directions across the star, to walk the circle around it.
    const reference = Math.abs(direction.z) < 0.9 ? upScratch.set(0, 0, 1) : upScratch.set(1, 0, 0)
    const side = sideScratch.crossVectors(direction, reference).normalize()
    const up = upScratch.crossVectors(side, direction)

    seen.clear()
    seen.add(getStarCell(direction.x, direction.y, direction.z, cellsPerFace))
    for (let sample = 0; sample < MARGIN_SAMPLES; sample++) {
      const angle = (sample / MARGIN_SAMPLES) * 2 * Math.PI
      const sideways = Math.cos(angle) * sineMargin
      const upwards = Math.sin(angle) * sineMargin

      seen.add(
        getStarCell(
          direction.x * cosineMargin + side.x * sideways + up.x * upwards,
          direction.y * cosineMargin + side.y * sideways + up.y * upwards,
          direction.z * cosineMargin + side.z * sideways + up.z * upwards,
          cellsPerFace,
        ),
      )
    }

    for (const cell of seen) lists[cell]!.push(star)
  }

  const starts = new Uint32Array(cellCount)
  const counts = new Uint32Array(cellCount)
  let total = 0
  let largestCount = 0

  for (let cell = 0; cell < cellCount; cell++) {
    starts[cell] = total
    counts[cell] = lists[cell]!.length
    total += lists[cell]!.length
    largestCount = Math.max(largestCount, lists[cell]!.length)
  }

  const records = new Uint32Array(total)

  for (let cell = 0; cell < cellCount; cell++) records.set(lists[cell]!, starts[cell]!)

  return { cellsPerFace, marginRadians, starts, counts, records, largestCount }
}
