import { EARTH_MEAN_RADIUS_METERS, latitudeToMercatorY, mercatorYToLatitude, WEB_MERCATOR_MAX_LATITUDE_RADIANS } from '@earthkit/globe/geodesy'

const DEGREES = Math.PI / 180
const MAXIMUM_LATITUDE_DEGREES = WEB_MERCATOR_MAX_LATITUDE_RADIANS / DEGREES

/** The ground's height at a place, in metres, or null where it is not known. */
export type HeightQuery = (longitudeDegrees: number, latitudeDegrees: number) => number | null

/** `[west, south, east, north]` in degrees; east goes past 180 across the antimeridian. */
export type AnalysisBounds = readonly [westDegrees: number, southDegrees: number, eastDegrees: number, northDegrees: number]

/** What an `ElevationGrid` covers. */
export interface ElevationGridOptions {
  bounds: AnalysisBounds
  columns: number
  rows: number
}

/**
 * The bounds of a square around a place, `radiusMeters` to each side. They end where the Web Mercator map does, at 85.05°:
 * past it nothing is left, and its south is its north.
 *
 * @example
 * ```ts
 * import { boundsAround, ElevationGrid } from '@earthkit/analysis'
 *
 * const grid = new ElevationGrid({ bounds: boundsAround([6.86, 45.83], 5000), columns: 256, rows: 256 })
 * ```
 */
export const boundsAround = ([longitudeDegrees, latitudeDegrees]: readonly [number, number, ...unknown[]], radiusMeters: number): AnalysisBounds => {
  const up = radiusMeters / EARTH_MEAN_RADIUS_METERS / DEGREES
  const across = Math.min(up / Math.max(Math.cos(latitudeDegrees * DEGREES), 0.01), 180)
  const clamp = (latitude: number): number => Math.min(Math.max(latitude, -MAXIMUM_LATITUDE_DEGREES), MAXIMUM_LATITUDE_DEGREES)

  return [longitudeDegrees - across, clamp(latitudeDegrees - up), longitudeDegrees + across, clamp(latitudeDegrees + up)]
}

/**
 * Terrain heights on a regular grid: what the analyses over an area read. Its cells are square on the Web Mercator map,
 * so a result lies on the terrain without being resampled; the first row is the northern one.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { boundsAround, createTerrainHeightQuery, ElevationGrid } from '@earthkit/analysis'
 *
 * declare const earth: Earth
 *
 * const grid = new ElevationGrid({ bounds: boundsAround([6.86, 45.83], 5000), columns: 200, rows: 200 })
 * grid.sample(createTerrainHeightQuery(earth))
 * console.log(grid.heightAt(6.9, 45.8), grid.missingShare)
 * ```
 */
export class ElevationGrid {
  readonly bounds: AnalysisBounds
  readonly columns: number
  readonly rows: number
  /** Row by row from the north-west, in metres; NaN where unknown. */
  readonly heights: Float32Array
  protected readonly northY: number
  protected readonly southY: number

  constructor({ bounds, columns, rows }: ElevationGridOptions) {
    const [west, south, east, north] = bounds

    if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns < 2 || rows < 2) {
      throw new Error(`ElevationGrid: columns and rows must be whole numbers of 2 or more, got ${columns} and ${rows}.`)
    }

    if (!(east > west) || !(north > south)) {
      throw new Error(`ElevationGrid: bounds are [west, south, east, north] with east past west (add 360 across the antimeridian), got [${bounds.join(', ')}].`)
    }

    this.bounds = bounds
    this.columns = columns
    this.rows = rows
    this.northY = latitudeToMercatorY(north * DEGREES)
    this.southY = latitudeToMercatorY(south * DEGREES)
    this.heights = new Float32Array(columns * rows).fill(Number.NaN)
  }

  /** The share of the points whose height is unknown. */
  get missingShare(): number {
    let missing = 0

    for (const height of this.heights) if (Number.isNaN(height)) missing++

    return missing / this.heights.length
  }

  /** Metres between two points beside each other in a row: along the row, and between the rows, there. */
  cellMeters(row: number): number {
    const [west, , east] = this.bounds

    return ((east - west) / (this.columns - 1)) * DEGREES * EARTH_MEAN_RADIUS_METERS * Math.cos(this.latitudeAt(row) * DEGREES)
  }

  /** Metres from a row to the next. */
  rowMeters(row: number): number {
    const next = row < this.rows - 1 ? row + 1 : row - 1

    return Math.abs(this.latitudeAt(row) - this.latitudeAt(next)) * DEGREES * EARTH_MEAN_RADIUS_METERS
  }

  longitudeAt(column: number): number {
    const [west, , east] = this.bounds

    return west + ((east - west) * column) / (this.columns - 1)
  }

  latitudeAt(row: number): number {
    return mercatorYToLatitude(this.northY + ((this.southY - this.northY) * row) / (this.rows - 1)) / DEGREES
  }

  /** The column of a longitude, whole at a point, between two otherwise. */
  columnOf(longitudeDegrees: number): number {
    const [west, , east] = this.bounds
    // The turn of the Earth that brings it nearest the grid.
    const turned = longitudeDegrees + Math.round(((west + east) / 2 - longitudeDegrees) / 360) * 360

    return ((turned - west) / (east - west)) * (this.columns - 1)
  }

  /** The row of a latitude, as `columnOf`. */
  rowOf(latitudeDegrees: number): number {
    return ((latitudeToMercatorY(latitudeDegrees * DEGREES) - this.northY) / (this.southY - this.northY)) * (this.rows - 1)
  }

  /** Reads every height. Large grids take a while: `sampleRows` does it a part at a time. */
  sample(heightAt: HeightQuery): this {
    this.sampleRows(heightAt, 0, this.rows)

    return this
  }

  /** Reads the heights of some rows. A height that is not known now stays as it was. True when one changed by a metre or more. */
  sampleRows(heightAt: HeightQuery, firstRow: number, endRow: number): boolean {
    let changed = false

    for (let row = firstRow; row < Math.min(endRow, this.rows); row++) {
      const latitude = this.latitudeAt(row)

      for (let column = 0; column < this.columns; column++) {
        const height = heightAt(this.longitudeAt(column), latitude)

        if (height === null) continue

        const index = row * this.columns + column

        if (!(Math.abs(this.heights[index]! - height) < 1)) changed = true

        this.heights[index] = height
      }
    }

    return changed
  }

  /** The height between the grid's points, or null outside it and beside unknown ones. */
  heightAt(longitudeDegrees: number, latitudeDegrees: number): number | null {
    const height = this.heightAtCell(this.columnOf(longitudeDegrees), this.rowOf(latitudeDegrees))

    return Number.isNaN(height) ? null : height
  }

  /** `heightAt` by column and row; NaN where unknown. @hot */
  heightAtCell(column: number, row: number): number {
    const { columns, rows, heights } = this

    if (!(column >= 0 && row >= 0 && column <= columns - 1 && row <= rows - 1)) return Number.NaN

    const left = Math.min(Math.floor(column), columns - 2)
    const top = Math.min(Math.floor(row), rows - 2)
    const across = column - left
    const down = row - top
    const index = top * columns + left
    const above = heights[index]! + (heights[index + 1]! - heights[index]!) * across
    const below = heights[index + columns]! + (heights[index + columns + 1]! - heights[index + columns]!) * across

    return above + (below - above) * down
  }
}
