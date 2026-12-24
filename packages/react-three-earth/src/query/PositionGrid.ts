import { countPositions, PreparedVolume, type GeographicVolume, type PositionColumns } from './queryVolume.js'

const SMALLEST_CELL_DEGREES = 0.25
const LARGEST_CELL_DEGREES = 90
/** Layers of cells over each other: aircraft fly in the first six. What is lower or higher is in the lowest or highest. */
const LAYER_METERS = 2500
const LAYER_COUNT = 6

/** The options of a `PositionGrid`. */
export interface PositionGridOptions {
  /** How wide and high a cell is, from 0.25 to 90. Small cells cost memory and time at every update, however few the positions: go under 1 for a million of them only. Default: 2. */
  cellDegrees?: number
}

/** @hot */
const clamp = (value: number, last: number): number => Math.min(Math.max(value, 0), last)

/** @hot */
const layerAt = (heightMeters: number): number => clamp(Math.floor(heightMeters / LAYER_METERS), LAYER_COUNT - 1)

/**
 * Positions sorted into cells of longitude, latitude and height, to look for them in many volumes at once: which sector each
 * aircraft is in, a thousand geofences. Sorting them, again each time they change, costs as much as some six calls of
 * `queryVolume` for 100,000 positions or more, a dozen for 10,000 and ninety for 1000: for fewer volumes use that. For
 * objects in an `@earthkit/tracks` `Tracks`, use its `queryVolumes`.
 *
 * @example
 * ```ts
 * import { PositionGrid, type GeographicVolume, type PositionColumns } from '@earthkit/globe/query'
 *
 * declare const positions: PositionColumns
 * declare const sectors: GeographicVolume[]
 *
 * const grid = new PositionGrid()
 * const found = new Uint32Array(positions.longitudesDegrees.length)
 *
 * // Again after each change of the positions.
 * grid.update(positions)
 * for (const sector of sectors) console.log(found.subarray(0, grid.query(sector, found)))
 * ```
 */
export class PositionGrid {
  protected readonly columnCount: number
  protected readonly rowCount: number
  /** Where each cell's positions start in `sorted`. A last cell, never looked in, has those with a NaN. */
  protected readonly starts: Uint32Array
  protected cells = new Uint32Array(0)
  protected sorted = new Uint32Array(0)
  protected positions: PositionColumns | null = null
  protected count = 0
  protected readonly test = new PreparedVolume()

  constructor({ cellDegrees = 2 }: PositionGridOptions = {}) {
    if (!(cellDegrees >= SMALLEST_CELL_DEGREES && cellDegrees <= LARGEST_CELL_DEGREES)) {
      throw new Error(`PositionGrid: cellDegrees must be from ${SMALLEST_CELL_DEGREES} to ${LARGEST_CELL_DEGREES}, got ${cellDegrees}.`)
    }

    // A whole number of cells round the Earth.
    this.columnCount = Math.round(360 / cellDegrees)
    this.rowCount = Math.round(180 / cellDegrees)
    this.starts = new Uint32Array(this.columnCount * this.rowCount * LAYER_COUNT + 2)
  }

  /** Sorts positions into the cells, in place of those before. The arrays are read again by `query`: call this after changing them. */
  update(positions: PositionColumns): void {
    const count = countPositions(positions, 'PositionGrid.update')

    if (count > this.sorted.length) {
      const length = Math.max(count, this.sorted.length * 2)

      this.cells = new Uint32Array(length)
      this.sorted = new Uint32Array(length)
    }

    this.positions = positions
    this.count = count
    this.sort(positions, count)
  }

  /**
   * Writes the indices of the positions in a volume into `target`, in no order, and returns how many: the same ones as
   * `queryVolume` finds.
   *
   * @param target - As long as the positions: any number of them can be in the volume.
   */
  query(volume: GeographicVolume, target: Uint32Array): number {
    const { positions, count, test } = this

    test.set(volume)
    if (positions === null) return 0

    if (count > target.length) throw new Error(`PositionGrid.query: target must hold at least ${count} values, it holds ${target.length}.`)

    return this.search(positions, target)
  }

  /** A counting sort. @hot */
  protected sort({ longitudesDegrees, latitudesDegrees, heightsMeters }: PositionColumns, count: number): void {
    const { starts, cells, sorted } = this

    starts.fill(0)
    for (let index = 0; index < count; index++) {
      const cell = this.cellAt(longitudesDegrees[index]!, latitudesDegrees[index]!, heightsMeters[index]!)

      cells[index] = cell
      starts[cell]!++
    }

    for (let cell = 1; cell < starts.length; cell++) starts[cell]! += starts[cell - 1]!

    for (let index = count - 1; index >= 0; index--) sorted[--starts[cells[index]!]!] = index
  }

  /** @hot */
  protected cellAt(longitudeDegrees: number, latitudeDegrees: number, heightMeters: number): number {
    const cell =
      (this.rowAt(latitudeDegrees) * this.columnCount + ((this.columnAt(longitudeDegrees) + this.columnCount) % this.columnCount)) * LAYER_COUNT +
      layerAt(heightMeters)

    return cell >= 0 ? cell : this.starts.length - 2
  }

  /** Counted from 180 degrees west, past the last one for longitudes over 180. @hot */
  protected columnAt(longitudeDegrees: number): number {
    return Math.floor(((longitudeDegrees + 180) * this.columnCount) / 360)
  }

  /** @hot */
  protected rowAt(latitudeDegrees: number): number {
    return clamp(Math.floor(((latitudeDegrees + 90) * this.rowCount) / 180), this.rowCount - 1)
  }

  /** @hot */
  protected search({ longitudesDegrees, latitudesDegrees, heightsMeters }: PositionColumns, target: Uint32Array): number {
    const { columnCount, starts, sorted, test } = this
    const lastRow = this.rowAt(test.north)
    // From 0, all the way round at most.
    const firstColumn = this.columnAt(test.middle - test.halfWidth) + columnCount
    const lastColumn = Math.min(this.columnAt(test.middle + test.halfWidth) + columnCount, firstColumn + columnCount - 1)
    const lowest = layerAt(test.lowest)
    const highest = layerAt(test.highest)
    let found = 0

    for (let row = this.rowAt(test.south); row <= lastRow; row++) {
      for (let column = firstColumn; column <= lastColumn; column++) {
        const cell = (row * columnCount + (column % columnCount)) * LAYER_COUNT
        const end = starts[cell + highest + 1]!

        for (let place = starts[cell + lowest]!; place < end; place++) {
          const index = sorted[place]!

          if (test.contains(longitudesDegrees[index]!, latitudesDegrees[index]!, heightsMeters[index]!)) target[found++] = index
        }
      }
    }

    return found
  }
}
