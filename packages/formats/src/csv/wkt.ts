import type { Geometry } from 'geojson'

import { checkGeometry } from '../validate.js'

const TYPES = new Map([
  ['POINT', 'Point'],
  ['LINESTRING', 'LineString'],
  ['POLYGON', 'Polygon'],
  ['MULTIPOINT', 'MultiPoint'],
  ['MULTILINESTRING', 'MultiLineString'],
  ['MULTIPOLYGON', 'MultiPolygon'],
])
const HEADER = /^\s*(?:SRID=(\d+);)?\s*([A-Z]+?)\s*(ZM|Z|M)?\s*(EMPTY\s*$|(?=\())/i
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

type Nested = number | Nested[]

// A position is the innermost array. M is a measure, not a height, so it is dropped.
const dropMeasure = (value: Nested[], keep: number): void => {
  if (typeof value[0] === 'number') value.length = Math.min(value.length, keep)
  else for (const child of value) dropMeasure(child as Nested[], keep)
}

// JSON takes neither `.5`, `5.` nor `+5`, which WKT writers may
const normalise = (ordinate: string): string => {
  if (!DECIMAL.test(ordinate)) throw new Error(`"${ordinate.slice(0, 32)}" is not a number in the WKT geometry.`)

  return String(Number(ordinate))
}

/** @internal */
export const looksLikeWkt = (text: string): boolean => HEADER.test(text)

/**
 * A WKT or EWKT geometry in WGS 84. Null for an EMPTY one.
 * @internal
 */
export const parseWkt = (text: string): Geometry | null => {
  const header = HEADER.exec(text)

  if (header === null) {
    throw new Error('Give a WKT geometry such as "POINT (2.35 48.85)", or pass longitudeColumn and latitudeColumn to read coordinate columns.')
  }

  const [start, srid, name, dimension, empty] = header

  if (srid !== undefined && srid !== '4326') throw new Error(`Unsupported SRID ${srid}. Reproject to WGS 84 (EPSG:4326) before reading.`)

  const type = TYPES.get(name!.toUpperCase())

  if (type === undefined) throw new Error(`Unsupported WKT type ${name!}. Use a point, line string or polygon, or their multi forms.`)

  if (empty !== '') return null

  // Positions become arrays, then the brackets do, and JSON says whether the rest was well formed
  const json = text
    .slice(start.length)
    .trim()
    .replaceAll(
      /[^\s(),][^(),]*/g,
      position =>
        `[${position
          .trim()
          .split(/\s+/)
          .map(ordinate => normalise(ordinate))
          .join(',')}]`,
    )
    .replaceAll('(', '[')
    .replaceAll(')', ']')
  let coordinates: Nested[]

  try {
    coordinates = JSON.parse(json) as Nested[]
  } catch (error) {
    throw new Error('The WKT geometry is not well formed. Check its numbers, commas and parentheses.', { cause: error })
  }

  if (type === 'Point') {
    if (coordinates.length !== 1) throw new Error('Give a WKT point exactly one position.')

    coordinates = coordinates[0] as Nested[]
  } else if (type === 'MultiPoint') {
    // Both "(1 2, 3 4)" and "((1 2), (3 4))" are written
    coordinates = coordinates.map(point => {
      if (!Array.isArray(point) || !Array.isArray(point[0])) return point

      if (point.length !== 1) throw new Error('Give each point of a MULTIPOINT one position, separated by commas.')

      return point[0]
    })
  }

  if (dimension !== undefined && dimension.toUpperCase() !== 'Z') dropMeasure(coordinates, dimension.length === 2 ? 3 : 2)

  return checkGeometry({ type, coordinates })
}
