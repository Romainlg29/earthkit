import type { FeatureCollection, LineString } from 'geojson'

import type { ElevationGrid } from './ElevationGrid.js'

/** What `computeContourLines` is asked. */
export interface ContourLinesOptions {
  /** Metres between two lines. */
  intervalMeters: number
  /** Every how many lines one is `major`. Default: 5. */
  majorEvery?: number
}

/** The properties of each contour line. */
export interface ContourLineProperties {
  heightMeters: number
  /** One line in `majorEvery`, to draw wider and label. */
  major: boolean
}

/** The most lines one call makes, so a wrong interval does not hang the page. */
const MAXIMUM_LEVELS = 2000

/** The sides of a cell a line passes, by which of its corners stand above (1: top left, 2: top right, 4: bottom right, 8: bottom left). */
const TOP = 0
const RIGHT = 1
const BOTTOM = 2
const LEFT = 3
const CASES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [],
  [[LEFT, TOP]],
  [[TOP, RIGHT]],
  [[LEFT, RIGHT]],
  [[RIGHT, BOTTOM]],
  [
    [LEFT, TOP],
    [RIGHT, BOTTOM],
  ],
  [[TOP, BOTTOM]],
  [[LEFT, BOTTOM]],
  [[BOTTOM, LEFT]],
  [[BOTTOM, TOP]],
  [
    [TOP, RIGHT],
    [BOTTOM, LEFT],
  ],
  [[BOTTOM, RIGHT]],
  [[RIGHT, LEFT]],
  [[RIGHT, TOP]],
  [[TOP, LEFT]],
  [],
]

/** The heights to draw: whole multiples of an interval, from `first` to `last`. */
interface Levels {
  first: number
  last: number
  intervalMeters: number
}

/**
 * The cells each height passes, in the grid's order: those of level `first + i` are in `cells` from `starts[i]` to
 * `starts[i + 1]`.
 */
interface CellsByLevel {
  starts: Uint32Array
  cells: Uint32Array
}

/** Calls back with each cell and the levels passing it, `from` to `to` (none when `from` is more than `to`). */
const visitCells = ({ columns, rows, heights }: ElevationGrid, levels: Levels, visit: (cell: number, from: number, to: number) => void): void => {
  const { first, last, intervalMeters } = levels

  for (let row = 0; row < rows - 1; row++) {
    for (let cell = row * columns; cell < (row + 1) * columns - 1; cell++) {
      const topLeft = heights[cell]!
      const topRight = heights[cell + 1]!
      const bottomLeft = heights[cell + columns]!
      const bottomRight = heights[cell + columns + 1]!
      const lowest = Math.min(topLeft, topRight, bottomLeft, bottomRight)
      const highest = Math.max(topLeft, topRight, bottomLeft, bottomRight)

      // One corner is unknown
      if (Number.isNaN(lowest)) continue

      let from = Math.max(first, Math.floor(lowest / intervalMeters))
      let to = Math.min(last, Math.ceil(highest / intervalMeters))

      // A corner at the very height counts as above it: a level passes from just over the lowest corner to the highest
      while (from <= to && from * intervalMeters <= lowest) from++

      while (to >= from && to * intervalMeters > highest) to--

      visit(cell, from, to)
    }
  }
}

/** Sorts the cells by level once, rather than looking through the whole grid for each. */
const sortCells = (grid: ElevationGrid, levels: Levels): CellsByLevel => {
  const starts = new Uint32Array(levels.last - levels.first + 2)

  visitCells(grid, levels, (_cell, from, to) => {
    for (let level = from; level <= to; level++) starts[level - levels.first + 1]!++
  })
  for (let index = 1; index < starts.length; index++) starts[index]! += starts[index - 1]!

  const cells = new Uint32Array(starts.at(-1)!)
  const next = starts.slice()

  visitCells(grid, levels, (cell, from, to) => {
    for (let level = from; level <= to; level++) cells[next[level - levels.first]!++] = cell
  })

  return { starts, cells }
}

/** Which corners of a cell stand above a height, as `CASES` counts them. */
const cornersAbove = (heights: Float32Array, cell: number, columns: number, level: number): number =>
  (heights[cell]! >= level ? 1 : 0) +
  (heights[cell + 1]! >= level ? 2 : 0) +
  (heights[cell + columns + 1]! >= level ? 4 : 0) +
  (heights[cell + columns]! >= level ? 8 : 0)

/**
 * The pieces of one height's lines: each side of the grid joined to the one or two it leads to. Every side has a number,
 * the ones along the rows first, then the ones along the columns.
 */
class SideLinks {
  /** The sides joined, in the order they came. */
  readonly sides: Uint32Array
  count = 0
  protected readonly links: Uint32Array
  /** How many of a side's two links are left. */
  protected readonly left: Uint8Array
  protected readonly grid: ElevationGrid

  constructor(grid: ElevationGrid) {
    const sides = grid.columns * grid.rows * 2

    this.grid = grid
    this.sides = new Uint32Array(sides)
    this.links = new Uint32Array(sides * 2)
    this.left = new Uint8Array(sides)
  }

  /** Joins the sides of the cells one height passes. The links of the height before must all be taken. */
  read(cells: Uint32Array, level: number): void {
    const { columns, heights } = this.grid

    this.count = 0
    for (const cell of cells) {
      for (const [from, to] of CASES[cornersAbove(heights, cell, columns, level)]!) {
        const fromSide = this.sideOf(cell, from)
        const toSide = this.sideOf(cell, to)

        this.join(fromSide, toSide)
        this.join(toSide, fromSide)
      }
    }
  }

  linksLeft(side: number): number {
    return this.left[side]!
  }

  /** Takes a side's last link out, at both ends. Returns the side it leads to, or -1 without one. */
  take(side: number): number {
    const { left, links } = this

    if (left[side] === 0) return -1

    const next = links[side * 2 + --left[side]!]!

    // The link back: the one kept moves to the first place
    if (links[next * 2] === side) links[next * 2] = links[next * 2 + 1]!

    left[next]!--

    return next
  }

  protected join(side: number, to: number): void {
    // A side met for the first time at this height: those of the height before have no link left
    if (this.left[side] === 0) this.sides[this.count++] = side

    this.links[side * 2 + this.left[side]!++] = to
  }

  protected sideOf(cell: number, side: number): number {
    const { columns, rows } = this.grid

    if (side === TOP) return cell

    if (side === BOTTOM) return cell + columns

    return columns * rows + (side === LEFT ? cell : cell + 1)
  }
}

/** The place on a side where the ground passes a height. */
const crossing = (grid: ElevationGrid, side: number, level: number): [number, number] => {
  const { columns, rows, heights } = grid
  const alongRow = side < columns * rows
  const index = alongRow ? side : side - columns * rows
  const column = index % columns
  const row = Math.floor(index / columns)
  const first = heights[index]!
  const second = heights[alongRow ? index + 1 : index + columns]!
  const share = (level - first) / (second - first)

  return alongRow ? [grid.longitudeAt(column + share), grid.latitudeAt(row)] : [grid.longitudeAt(column), grid.latitudeAt(row + share)]
}

/** Follows the pieces from a side to the line's end, taking them out as it goes. */
const follow = (grid: ElevationGrid, links: SideLinks, start: number, level: number): Array<[number, number]> => {
  let last = crossing(grid, start, level)
  const line = [last]

  for (let side = links.take(start); side !== -1; side = links.take(side)) {
    const place = crossing(grid, side, level)

    // Through a point of the grid at the very height of the line, several sides are crossed at one place
    if (place[0] === last[0] && place[1] === last[1]) continue

    line.push(place)
    last = place
  }

  return line
}

/** The whole lines at one height. */
const linesAt = (grid: ElevationGrid, links: SideLinks, level: number): Array<Array<[number, number]>> => {
  const lines: Array<Array<[number, number]>> = []
  // From their ends first, so an open line comes out whole; what is left closes on itself
  const ends = links.sides.slice(0, links.count).filter(side => links.linksLeft(side) === 1)

  for (const starts of [ends, links.sides.subarray(0, links.count)]) {
    for (const start of starts) {
      if (links.linksLeft(start) === 0) continue

      const line = follow(grid, links, start, level)

      if (line.length > 1) lines.push(line)
    }
  }

  return lines
}

/**
 * The contour lines of a grid as GeoJSON, joined into whole lines, each with its height: to export, or to style and label
 * with a map style (`symbol-placement: 'line'`). To see contours on the terrain only, the `Contours` plugin needs no
 * geometry and stays sharp at every zoom.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { boundsAround, computeContourLines, createTerrainHeightQuery, ElevationGrid } from '@earthkit/analysis'
 *
 * declare const earth: Earth
 *
 * const grid = new ElevationGrid({ bounds: boundsAround([6.86, 45.83], 5000), columns: 256, rows: 256 })
 * const contours = computeContourLines(grid.sample(createTerrainHeightQuery(earth)), { intervalMeters: 50 })
 * console.log(contours.features.length)
 * ```
 */
export const computeContourLines = (
  grid: ElevationGrid,
  { intervalMeters, majorEvery = 5 }: ContourLinesOptions,
): FeatureCollection<LineString, ContourLineProperties> => {
  if (!(intervalMeters > 0)) throw new Error(`computeContourLines: intervalMeters must be more than 0, got ${intervalMeters}.`)

  let lowest = Infinity
  let highest = -Infinity

  for (const height of grid.heights) {
    if (height < lowest) lowest = height

    if (height > highest) highest = height
  }

  const firstLevel = Math.ceil(lowest / intervalMeters)
  const lastLevel = Math.floor(highest / intervalMeters)
  const collection: FeatureCollection<LineString, ContourLineProperties> = { type: 'FeatureCollection', features: [] }

  if (!Number.isFinite(lowest)) return collection

  if (lastLevel - firstLevel > MAXIMUM_LEVELS) {
    throw new Error(`computeContourLines: ${lastLevel - firstLevel} lines from ${Math.round(lowest)} m to ${Math.round(highest)} m; raise intervalMeters.`)
  }

  if (lastLevel < firstLevel) return collection

  const { starts, cells } = sortCells(grid, { first: firstLevel, last: lastLevel, intervalMeters })
  const links = new SideLinks(grid)

  for (let level = firstLevel; level <= lastLevel; level++) {
    const heightMeters = level * intervalMeters

    links.read(cells.subarray(starts[level - firstLevel]!, starts[level - firstLevel + 1]!), heightMeters)
    for (const coordinates of linesAt(grid, links, heightMeters)) {
      collection.features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates },
        properties: { heightMeters, major: level % majorEvery === 0 },
      })
    }
  }

  return collection
}
