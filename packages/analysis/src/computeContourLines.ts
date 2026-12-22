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

/** Every side of the grid has a number: the ones along the rows first, then the ones along the columns. */
const sideKey = ({ columns, rows }: ElevationGrid, column: number, row: number, side: number): number => {
  const acrossRows = columns * rows

  if (side === TOP) return row * columns + column

  if (side === BOTTOM) return (row + 1) * columns + column

  return acrossRows + row * columns + (side === LEFT ? column : column + 1)
}

/** The place on a side where the ground passes a height. */
const crossing = (grid: ElevationGrid, key: number, level: number): [number, number] => {
  const { columns, rows, heights } = grid
  const alongRow = key < columns * rows
  const index = alongRow ? key : key - columns * rows
  const column = index % columns
  const row = Math.floor(index / columns)
  const first = heights[index]!
  const second = heights[alongRow ? index + 1 : index + columns]!
  const share = (level - first) / (second - first)

  return alongRow ? [grid.longitudeAt(column + share), grid.latitudeAt(row)] : [grid.longitudeAt(column), grid.latitudeAt(row + share)]
}

/** Which corners of a cell stand above a height, as `CASES` counts them; none when one is unknown. */
const cornersAbove = (heights: Float32Array, index: number, columns: number, level: number): number => {
  const topLeft = heights[index]!
  const topRight = heights[index + 1]!
  const bottomLeft = heights[index + columns]!
  const bottomRight = heights[index + columns + 1]!

  if (Number.isNaN(topLeft + topRight + bottomLeft + bottomRight)) return 0

  return (topLeft >= level ? 1 : 0) + (topRight >= level ? 2 : 0) + (bottomRight >= level ? 4 : 0) + (bottomLeft >= level ? 8 : 0)
}

/** The pieces of one height's lines: each side of the grid joined to the one or two it leads to. */
const linkSides = (grid: ElevationGrid, level: number): Map<number, number[]> => {
  const { columns, rows, heights } = grid
  const links = new Map<number, number[]>()
  const link = (from: number, to: number): void => {
    const held = links.get(from)

    if (held === undefined) links.set(from, [to])
    else held.push(to)
  }

  for (let row = 0; row < rows - 1; row++) {
    for (let column = 0; column < columns - 1; column++) {
      const index = row * columns + column

      for (const [from, to] of CASES[cornersAbove(heights, index, columns, level)]!) {
        const fromKey = sideKey(grid, column, row, from)
        const toKey = sideKey(grid, column, row, to)

        link(fromKey, toKey)
        link(toKey, fromKey)
      }
    }
  }

  return links
}

/** Follows the pieces from a side to the line's end, taking them out as it goes. */
const follow = (links: Map<number, number[]>, start: number): number[] => {
  const line = [start]
  let current = start

  for (;;) {
    const next = links.get(current)?.pop()

    if (next === undefined) return line

    const back = links.get(next)!

    back.splice(back.indexOf(current), 1)
    line.push(next)
    current = next
  }
}

/** Through a point of the grid at the very height of the line, several sides are crossed at one place. */
const withoutRepeats = (places: ReadonlyArray<[number, number]>): Array<[number, number]> =>
  places.filter(([x, y], index) => index === 0 || x !== places[index - 1]![0] || y !== places[index - 1]![1])

/** The whole lines at one height. */
const linesAt = (grid: ElevationGrid, heightMeters: number): Array<Array<[number, number]>> => {
  const links = linkSides(grid, heightMeters)
  // From their ends first, so an open line comes out whole; what is left closes on itself.
  const ends = [...links].filter(([, held]) => held.length === 1).map(([key]) => key)
  const lines: Array<Array<[number, number]>> = []

  for (const start of [...ends, ...links.keys()]) {
    if (links.get(start)!.length === 0) continue

    const coordinates = withoutRepeats(follow(links, start).map(key => crossing(grid, key, heightMeters)))

    if (coordinates.length > 1) lines.push(coordinates)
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

  for (let level = firstLevel; level <= lastLevel; level++) {
    const heightMeters = level * intervalMeters

    for (const coordinates of linesAt(grid, heightMeters)) {
      collection.features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates },
        properties: { heightMeters, major: level % majorEvery === 0 },
      })
    }
  }

  return collection
}
