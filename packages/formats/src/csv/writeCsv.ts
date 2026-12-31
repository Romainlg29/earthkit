import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'

import { yieldToPage } from '../yieldToPage.js'

/** The delimiter and how to interrupt a write. */
export interface WriteCsvOptions {
  /** Defaults to a comma. */
  delimiter?: string
  /** Stop between pieces. The promise rejects with the signal's reason. */
  signal?: AbortSignal
}

const PART_CHARACTERS = 32 * 1024

const number = (value: number): string => {
  if (!Number.isFinite(value)) throw new Error('Use finite numbers for all coordinates and heights.')

  return String(value)
}

const position = (value: Position): string => value.map(ordinate => number(ordinate)).join(' ')
const list = <Item>(items: Item[], write: (item: Item) => string): string => `(${items.map(item => write(item)).join(', ')})`
const line = (value: Position[]): string => list(value, point => position(point))
const rings = (value: Position[][]): string => list(value, ring => line(ring))

const wktOf = (geometry: Geometry): string => {
  switch (geometry.type) {
    case 'Point':
      return `POINT (${position(geometry.coordinates)})`
    case 'MultiPoint':
      return `MULTIPOINT ${line(geometry.coordinates)}`
    case 'LineString':
      return `LINESTRING ${line(geometry.coordinates)}`
    case 'MultiLineString':
      return `MULTILINESTRING ${rings(geometry.coordinates)}`
    case 'Polygon':
      return `POLYGON ${rings(geometry.coordinates)}`
    case 'MultiPolygon':
      return `MULTIPOLYGON ${list(geometry.coordinates, polygon => rings(polygon))}`
    case 'GeometryCollection':
      throw new Error('CSV cannot hold a GeometryCollection. Split it into one feature per geometry.')
  }
}

/** Points get columns of their own; anything else needs WKT. */
interface Layout {
  points: boolean
  height: boolean
  id: boolean
  keys: string[]
}

const layoutOf = (features: Feature<Geometry | null>[]): Layout => {
  const keys = new Set<string>()
  let points = true
  let height = false
  let id = false

  for (const { geometry, properties, id: featureId } of features) {
    if (geometry !== null && geometry.type !== 'Point') points = false
    else if (geometry?.type === 'Point' && geometry.coordinates.length > 2) height = true

    if (featureId !== undefined) id = true

    for (const key in properties) keys.add(key)
  }

  return { points, height, id, keys: [...keys] }
}

const escaper = (delimiter: string): ((value: unknown) => string) => {
  return value => {
    if (value === undefined || value === null) return ''

    const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
    // Quoting all three common delimiters keeps the reader's detection right
    const plain = !text.includes(delimiter) && !/[",;\t\r\n]|^\s|\s$/.test(text)

    return plain ? text : `"${text.replaceAll('"', '""')}"`
  }
}

const geometryCells = (geometry: Geometry | null, { points, height }: Layout): string[] => {
  if (!points) return [geometry === null ? '' : wktOf(geometry)]

  const coordinates = geometry === null ? [] : (geometry as { coordinates: Position }).coordinates
  const cells = [0, 1].map(axis => (coordinates.length > axis ? number(coordinates[axis]!) : ''))

  if (height) cells.push(coordinates.length > 2 ? number(coordinates[2]!) : '')

  return cells
}

/** The geometry's columns, `id`, then the properties, renamed where they would take one of those names. */
const headerOf = ({ points, height, id, keys }: Layout): string[] => {
  const columns = points ? ['longitude', 'latitude', ...(height ? ['height'] : [])] : ['wkt']

  if (id) columns.push('id')

  const taken = new Set(columns)

  for (const key of keys) {
    let name = key

    for (let copy = 2; taken.has(name); copy++) name = `${key}_${copy}`

    taken.add(name)
    columns.push(name)
  }

  return columns
}

const rowOf = ({ geometry, properties, id }: Feature<Geometry | null>, layout: Layout, escape: (value: unknown) => string): string[] => {
  const cells = geometryCells(geometry, layout)

  // WKT holds commas, so it is quoted like any other cell
  if (!layout.points) cells[0] = escape(cells[0])

  if (layout.id) cells.push(escape(id))

  for (const key of layout.keys) cells.push(escape(properties?.[key]))

  return cells
}

/**
 * Export a GeoJSON collection as a CSV Blob. Points get `longitude` and `latitude` columns (and `height` when one has it);
 * anything else gets a `wkt` column. Then come `id` and the properties. Objects are written as JSON.
 * A spreadsheet reads a cell that starts with `=` as a formula: check data you did not make before opening it in one.
 *
 * @example
 * ```ts
 * import { writeCsv } from '@earthkit/formats/csv'
 * import type { FeatureCollection, Point } from 'geojson'
 *
 * declare const sites: FeatureCollection<Point>
 * const file = await writeCsv(sites)
 * ```
 */
export const writeCsv = async (data: FeatureCollection<Geometry | null>, { delimiter = ',', signal }: WriteCsvOptions = {}): Promise<Blob> => {
  signal?.throwIfAborted()

  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error('Pass a GeoJSON FeatureCollection to writeCsv.')

  if (delimiter.length !== 1 || /["\r\n]/.test(delimiter)) throw new Error('Pass one character as the CSV delimiter, such as "," or ";".')

  const layout = layoutOf(data.features)
  const escape = escaper(delimiter)
  const parts: Blob[] = []
  const header = headerOf(layout).map(name => escape(name))
  let pending = `${header.join(delimiter)}\r\n`
  let start = performance.now()

  for (const feature of data.features) {
    // A blank line would be skipped on reading
    pending += `${rowOf(feature, layout, escape).join(delimiter) || '""'}\r\n`
    if (pending.length < PART_CHARACTERS) continue

    parts.push(new Blob([pending]))
    pending = ''
    if (performance.now() - start >= 3) {
      await yieldToPage()
      signal?.throwIfAborted()
      start = performance.now()
    }
  }

  if (pending.length > 0) parts.push(new Blob([pending]))

  return new Blob(parts, { type: delimiter === '\t' ? 'text/tab-separated-values' : 'text/csv' })
}
