import type { Geometry, Position } from 'geojson'

import { messageOf } from '../errors.js'
import type { FeatureParser, FeatureSink } from '../features/sink.js'
import { readText } from '../features/readText.js'
import type { GeoJsonFeature } from '../validate.js'
import { CsvTokenizer, type CsvRow } from './tokenizer.js'
import { looksLikeWkt, parseWkt } from './wkt.js'

/** What a CSV file's columns hold. Names match the header row, whatever their case. */
export interface CsvColumns {
  /** The delimiter. By default the one of comma, semicolon and tab that the header uses most. */
  delimiter?: string
  /** By default a column named `longitude`, `lon`, `lng`, `long` or `x`. */
  longitudeColumn?: string
  /** By default a column named `latitude`, `lat` or `y`. */
  latitudeColumn?: string
  /** Metres for each point's third coordinate. No column is used by default. */
  heightColumn?: string
  /** A column of WKT geometries. By default `wkt`, `geometry`, `geom` or `the_geom`, ahead of coordinate columns. */
  geometryColumn?: string
  /** A column that gives each feature its `id`. */
  idColumn?: string
  /** Turn cells such as `12.5` into numbers. `007` and very long integers stay strings. Defaults to true. */
  parseNumbers?: boolean
  /** The file's text encoding, such as `windows-1252`. Defaults to `utf-8`. */
  encoding?: string
}

const LONGITUDE_NAMES = ['longitude', 'lon', 'lng', 'long', 'x']
const LATITUDE_NAMES = ['latitude', 'lat', 'y']
const GEOMETRY_NAMES = ['wkt', 'geometry', 'geom', 'the_geom']
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/

const numberOrText = (text: string): number | string => {
  if (!NUMBER.test(text)) return text

  const value = Number(text)

  return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)) ? value : text
}

/** The columns' indexes, -1 for those there are none of. */
interface Columns {
  longitude: number
  latitude: number
  height: number
  geometry: number
  id: number
  /** The geometry column was found by its name, not given. */
  guessed: boolean
}

const listed = (header: string[]): string => header.join(', ').slice(0, 256)

// The given columns, or else the ones found by their names
const pairOf = (first: (names: string[]) => number, longitude: number, latitude: number): [number, number] => [
  longitude === -1 ? first(LONGITUDE_NAMES) : longitude,
  latitude === -1 ? first(LATITUDE_NAMES) : latitude,
]

const findColumns = (header: string[], options: CsvColumns): Columns => {
  const lower = header.map(name => name.trim().toLowerCase())
  const named = (name: string | undefined, role: string): number => {
    if (name === undefined) return -1

    const index = lower.indexOf(name.trim().toLowerCase())

    if (index === -1) throw new Error(`CSV has no column "${name}" for ${role}. Its columns are: ${listed(header)}.`)

    return index
  }
  const first = (names: string[]): number => names.map(name => lower.indexOf(name)).find(index => index !== -1) ?? -1
  let longitude = named(options.longitudeColumn, 'longitudeColumn')
  let latitude = named(options.latitudeColumn, 'latitudeColumn')
  let geometry = named(options.geometryColumn, 'geometryColumn')
  const height = named(options.heightColumn, 'heightColumn')
  const hasPointColumns = longitude !== -1 || latitude !== -1 || height !== -1

  if (geometry !== -1 && hasPointColumns) {
    throw new Error('Pass either geometryColumn or longitudeColumn, latitudeColumn and heightColumn: a WKT geometry holds its own.')
  }

  // A file with a WKT column often has centroid or unrelated x and y columns beside it, so WKT wins
  if (geometry === -1 && !hasPointColumns) geometry = first(GEOMETRY_NAMES)

  // A guessed WKT column may turn out to hold something else: then the coordinate columns are read
  const guessed = geometry !== -1 && options.geometryColumn === undefined

  if (geometry === -1 || guessed) {
    const pair = pairOf(first, longitude, latitude)

    // A lone `x` or `lat` beside a WKT column is an ordinary property
    if (!guessed || !pair.includes(-1)) [longitude, latitude] = pair
  }

  if (geometry === -1 && (longitude === -1 || latitude === -1)) {
    throw new Error(`CSV has no coordinate columns. Pass longitudeColumn and latitudeColumn, or geometryColumn. Its columns are: ${listed(header)}.`)
  }

  return { longitude, latitude, height, geometry, guessed, id: named(options.idColumn, 'idColumn') }
}

const uniqueNames = (header: string[]): string[] => {
  const used = new Set<string>()

  return header.map((name, index) => {
    // Assigning `__proto__` would set the prototype instead of a property
    const trimmed = name.trim()
    const base = trimmed === '__proto__' ? '_proto_' : trimmed || `column_${index + 1}`
    let unique = base

    for (let copy = 2; used.has(unique); copy++) unique = `${base}_${copy}`

    used.add(unique)

    return unique
  })
}

/** The columns by their part in a feature, from the header row. */
class CsvSchema {
  readonly names: string[]
  longitude: number
  latitude: number
  readonly height: number
  geometry: number
  readonly id: number
  protected readonly guessed: boolean

  constructor(header: string[], options: CsvColumns) {
    const found = findColumns(header, options)

    this.longitude = found.longitude
    this.latitude = found.latitude
    this.geometry = found.geometry
    this.height = found.height
    this.guessed = found.guessed
    this.id = found.id
    this.names = uniqueNames(header)
  }

  /** Chooses between a guessed WKT column and coordinate columns, from the first row. */
  settle(fields: string[]): void {
    const { geometry, longitude, latitude } = this

    if (geometry === -1 || longitude === -1 || latitude === -1) return

    const cell = this.guessed ? (fields[geometry] ?? '').trim() : ''

    if (cell === '' || looksLikeWkt(cell)) {
      this.longitude = -1
      this.latitude = -1
    } else this.geometry = -1
  }

  isProperty(index: number): boolean {
    return index !== this.longitude && index !== this.latitude && index !== this.geometry && index !== this.height
  }
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

const coordinate = (text: string, delimiter: string): number => {
  // Spreadsheets in many countries write "48,85" and separate the columns with semicolons. In a tab-separated file a
  // comma may as well group thousands, so it is refused there.
  const decimal = delimiter === ';' ? text.replace(',', '.') : text
  const value = DECIMAL.test(decimal) ? Number(decimal) : Number.NaN

  if (!Number.isFinite(value)) throw new Error(`"${text.slice(0, 32)}" is not a number. Give coordinates in decimal degrees.`)

  return value
}

const checkRange = (position: Position): void => {
  if (Math.abs(position[0]!) > 360 || Math.abs(position[1]!) > 90) {
    throw new Error('Coordinates outside longitude and latitude ranges. Reproject to WGS 84 (EPSG:4326) and check the column order.')
  }
}

const checkRanges = (value: Position | Position[] | Position[][] | Position[][][]): void => {
  if (typeof value[0] === 'number') checkRange(value as Position)
  else for (const child of value as Position[][]) checkRanges(child)
}

const pointOf = (fields: string[], schema: CsvSchema, delimiter: string): Geometry | null => {
  const longitude = fields[schema.longitude]?.trim() ?? ''
  const latitude = fields[schema.latitude]?.trim() ?? ''

  if (longitude === '' && latitude === '') return null

  const position = [coordinate(longitude || 'empty', delimiter), coordinate(latitude || 'empty', delimiter)]
  const height = schema.height === -1 ? '' : (fields[schema.height]?.trim() ?? '')

  checkRange(position)
  if (height !== '') position.push(coordinate(height, delimiter))

  return { type: 'Point', coordinates: position }
}

const wktOf = (text: string): Geometry | null => {
  if (text.trim() === '') return null

  const geometry = parseWkt(text)

  if (geometry !== null && geometry.type !== 'GeometryCollection') checkRanges(geometry.coordinates)

  return geometry
}

const featureOf = ({ fields }: CsvRow, schema: CsvSchema, delimiter: string, parseNumbers: boolean): GeoJsonFeature => {
  const properties: Record<string, number | string | null> = {}
  const { names } = schema

  for (let index = 0; index < names.length; index++) {
    if (!schema.isProperty(index)) continue

    const text = fields[index] ?? ''

    // oxlint-disable-next-line earthkit/no-object-dictionaries -- GeoJSON properties are a plain object
    properties[names[index]!] = text === '' ? null : parseNumbers ? numberOrText(text) : text
  }

  const geometry = schema.geometry === -1 ? pointOf(fields, schema, delimiter) : wktOf(fields[schema.geometry] ?? '')
  const feature: GeoJsonFeature = { type: 'Feature', properties, geometry }
  const id = schema.id === -1 ? '' : (fields[schema.id] ?? '')

  // Only a number that writes back the same: `1.10` and `1.1` are two ids
  if (id !== '') feature.id = parseNumbers && String(numberOrText(id)) === id ? numberOrText(id) : id

  return feature
}

/** What every row of one file is read with. */
interface RowReader {
  schema: CsvSchema
  delimiter: string
  parseNumbers: boolean
  settled: boolean
}

const addRows = async (rows: CsvRow[], reader: RowReader, sink: FeatureSink): Promise<void> => {
  const { schema, delimiter, parseNumbers } = reader

  for (const row of rows) {
    if (!reader.settled) {
      schema.settle(row.fields)
      reader.settled = true
    }

    if (row.fields.length > schema.names.length) {
      sink.warn('extra-fields', count => `${count} ${count === 1 ? 'row has' : 'rows have'} more cells than the header; the extra ones are left out.`)
    }

    let feature: GeoJsonFeature

    try {
      feature = featureOf(row, schema, delimiter, parseNumbers)
    } catch (error) {
      throw new Error(`CSV at line ${row.line}: ${messageOf(error)}`, { cause: error })
    }

    const wait = sink.add(feature)

    if (wait !== undefined) await wait
  }
}

/** @internal */
export const parseCsv: FeatureParser<CsvColumns> = async (file, options, sink, signal) => {
  const { delimiter, parseNumbers = true, encoding } = options

  if (delimiter !== undefined && (delimiter.length !== 1 || delimiter === '"' || delimiter === '\n')) {
    throw new Error('Pass one character as the CSV delimiter, such as "," or ";".')
  }

  const tokenizer = new CsvTokenizer(delimiter)
  let schema: CsvSchema | undefined
  let reader: RowReader | undefined
  const read = async (rows: CsvRow[]): Promise<void> => {
    if (schema === undefined) {
      const header = rows.shift()

      if (header === undefined) return

      schema = new CsvSchema(header.fields, options)
      reader = { schema, delimiter: tokenizer.delimiter!, parseNumbers, settled: false }
    }

    await addRows(rows, reader!, sink)
  }

  await readText(file, text => read(tokenizer.push(text)), signal, encoding)
  await read(tokenizer.push('', true))

  if (schema === undefined) throw new Error('The CSV file is empty. Give it a header row that names its columns.')
}
