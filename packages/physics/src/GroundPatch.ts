import type { GroundSampler } from './GroundSampler.js'

/**
 * A square of ground as a grid of heights, in the local frame of a `GroundCollision` (x east, y north, z up, metres).
 * Neighbouring patches share the heights of their common edge, so they meet without a step.
 */
export interface GroundPatch {
  /** Its south-west corner. */
  readonly westMeters: number
  readonly southMeters: number
  /** The side of a grid cell, metres. */
  readonly cellSizeMeters: number
  /** Cells along each side; there are `cells + 1` heights a side. */
  readonly cells: number
  /** Heights, metres up from the origin: row by row from the south, each from the west. */
  readonly heightsMeters: Float32Array
}

/**
 * Reads the ground of a whole patch into `heightsMeters`; false, part way through, where some of it is not loaded.
 *
 * @internal
 * @hot
 */
export const samplePatch = (ground: GroundSampler, patch: Readonly<GroundPatch>, heightsMeters: Float32Array): boolean => {
  const { westMeters, southMeters, cellSizeMeters, cells } = patch
  let index = 0

  for (let row = 0; row <= cells; row++) {
    for (let column = 0; column <= cells; column++) {
      const upMeters = ground.upMeters(westMeters + column * cellSizeMeters, southMeters + row * cellSizeMeters)

      if (upMeters === null) return false

      heightsMeters[index++] = upMeters
    }
  }

  return true
}

/**
 * The patch's height at a point over it (clamped to its edges), between its grid's heights.
 *
 * @internal
 * @hot
 */
export const patchUpMeters = (
  { westMeters, southMeters, cellSizeMeters, cells, heightsMeters }: GroundPatch,
  eastMeters: number,
  northMeters: number,
): number => {
  const alongEast = Math.min(Math.max((eastMeters - westMeters) / cellSizeMeters, 0), cells)
  const alongNorth = Math.min(Math.max((northMeters - southMeters) / cellSizeMeters, 0), cells)
  const column = Math.min(Math.floor(alongEast), cells - 1)
  const row = Math.min(Math.floor(alongNorth), cells - 1)
  const corner = row * (cells + 1) + column
  const eastShare = alongEast - column
  const northShare = alongNorth - row
  const south = heightsMeters[corner]! * (1 - eastShare) + heightsMeters[corner + 1]! * eastShare
  const north = heightsMeters[corner + cells + 1]! * (1 - eastShare) + heightsMeters[corner + cells + 2]! * eastShare

  return south * (1 - northShare) + north * northShare
}

/**
 * Whether two grids of heights differ anywhere by more than `toleranceMeters`.
 *
 * @internal
 * @hot
 */
export const heightsDiffer = (before: Float32Array, after: Float32Array, toleranceMeters: number): boolean => {
  for (let index = 0; index < before.length; index++) {
    if (Math.abs(before[index]! - after[index]!) > toleranceMeters) return true
  }

  return false
}
