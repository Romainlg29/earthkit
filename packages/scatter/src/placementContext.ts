import type { ScatterExpressionContext } from './expression.js'
import { cellRandom } from './placement/seededBlocks.js'

/**
 * A grid's value at u, v (0 to 1 from the west and the south), bilinear between cell centres.
 * @hot
 * @example
 * import { sampleGrid } from '@earthkit/scatter/placement'
 *
 * // A 2 x 2 grid of weights, read in the middle.
 * const weight = sampleGrid(new Float32Array([0, 1, 0, 1]), 2, 0.5, 0.5)
 */
export const sampleGrid = (grid: Float32Array, size: number, uCoordinate: number, vCoordinate: number): number => {
  if (size < 2) return grid[0] ?? 0

  const x = Math.min(size - 1, Math.max(0, uCoordinate * size - 0.5))
  const y = Math.min(size - 1, Math.max(0, vCoordinate * size - 0.5))
  const column = Math.min(size - 2, Math.floor(x))
  const row = Math.min(size - 2, Math.floor(y))
  const columnFraction = x - column
  const rowFraction = y - row
  const at = row * size + column
  const bottom = grid[at]! + (grid[at + 1]! - grid[at]!) * columnFraction
  const top = grid[at + size]! + (grid[at + size + 1]! - grid[at + size]!) * columnFraction

  return bottom + (top - bottom) * rowFraction
}

/**
 * Internal: the mean of an array (0 when empty).
 * @internal
 */
export const mean = (values: Float32Array): number => {
  let sum = 0

  for (const value of values) sum += value

  return values.length === 0 ? 0 : sum / values.length
}

/**
 * Internal: what an object's expressions read, kept for a whole tile: the ground under the candidate, and its cell and
 * place on the density map for `['random']` and `['get', name]`.
 * @internal
 */
export class PlacementExpressionContext implements ScatterExpressionContext {
  elevation = 0
  slope = 0
  aspect = 0
  longitude = 0
  latitude = 0
  weight = 1
  /** The candidate's cell, which seeds `['random']`. */
  cellColumn = 0
  cellRow = 0
  seed = 0
  /** The candidate on the density map, 0 to 1 from the west and the south. */
  uCoordinate = 0
  vCoordinate = 0
  densityGrid: Float32Array | null = null
  densitySize = 0
  propertyGrids: Record<string, Float32Array> | null = null

  /** @hot */
  readonly random = (salt: number): number => cellRandom(this.cellColumn, this.cellRow, this.seed, salt)

  /** @hot */
  readonly get = (name: string): number => {
    const values = this.propertyGrids?.[name]

    if (values === undefined || this.densitySize === 0) return 0

    return values[this.nearestCell()]!
  }

  /**
   * The density map's cell nearest the candidate: a property belongs to one feature, not a blend across its edge. An
   * object near the edge, standing on the blended weight of a cell outside, reads the weightiest cell around it instead.
   * @hot
   */
  protected nearestCell(): number {
    const { densityGrid, densitySize } = this
    const column = Math.min(densitySize - 1, Math.max(0, Math.floor(this.uCoordinate * densitySize)))
    const row = Math.min(densitySize - 1, Math.max(0, Math.floor(this.vCoordinate * densitySize)))
    let at = row * densitySize + column

    if (densityGrid === null || !(densityGrid[at]! <= 0)) return at

    const lastRow = Math.min(densitySize - 1, row + 1)
    const lastColumn = Math.min(densitySize - 1, column + 1)

    for (let neighbourRow = Math.max(0, row - 1); neighbourRow <= lastRow; neighbourRow++) {
      for (let neighbourColumn = Math.max(0, column - 1); neighbourColumn <= lastColumn; neighbourColumn++) {
        const neighbour = neighbourRow * densitySize + neighbourColumn

        if (densityGrid[neighbour]! > densityGrid[at]!) at = neighbour
      }
    }

    return at
  }
}
