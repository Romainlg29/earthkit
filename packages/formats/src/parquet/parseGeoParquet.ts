import type { Geometry } from 'geojson'
import { asyncBufferFromBlob, parquetMetadataAsync, parquetScan, type FileMetaData, type ParquetScan, type RowGroup } from 'hyparquet'

import { notBuiltIn, type Projects } from '../crs/project.js'
import { Reprojector } from '../crs/reproject.js'
import { messageOf } from '../errors.js'
import type { FeatureParser, FeatureSink } from '../features/sink.js'
import type { GeoJsonFeature } from '../validate.js'
import { readWkb } from '../wkb/readWkb.js'
import { mayMeet, meets, type Bounds } from './bounds.js'
import { compressors } from './compressors.js'
import { geometryColumnOf, topColumns, type GeometryColumn } from './geoMetadata.js'
import { dateOf, jsonValue } from './values.js'

/** Which columns and area to read. */
export interface GeoParquetSelection {
  /** The columns to keep, which are the only ones read. All by default. */
  columns?: string[]
  /** A column that gives each feature its `id`. */
  idColumn?: string
  /** The geometry to read of a file that has several. Its primary one by default. */
  geometryColumn?: string
  /** `[west, south, east, north]` in degrees: only the features whose box meets it are read. */
  bounds?: Bounds
}

/** @internal */
export interface GeoParquetOptions extends GeoParquetSelection {
  /** Whether the app gave a projection, and for which systems. */
  projects?: Projects
}

/** More than a page can hold. */
const MOST_ROWS = 5_000_000
/** What the read columns of one row group may inflate to. */
const MOST_GROUP_BYTES = 1024 ** 3

// Geometry stays as bytes: the reader here has limits, and reads M apart from Z
const PARSERS = {
  geometryFromBytes: (bytes: Uint8Array) => bytes,
  geographyFromBytes: (bytes: Uint8Array) => bytes,
  dateFromDays: dateOf,
}

interface Selected {
  geometry: GeometryColumn
  /** The property columns, without the id column when it was not asked for. */
  columns: string[]
  idColumn: string | undefined
}

const isText = ({ type, converted_type: converted, logical_type: logical }: FileMetaData['schema'][number]): boolean => {
  if (type !== 'BYTE_ARRAY' && type !== 'FIXED_LEN_BYTE_ARRAY') return converted !== 'INTERVAL'

  return (
    converted === 'UTF8' ||
    converted === 'JSON' ||
    converted === 'DECIMAL' ||
    logical?.type === 'STRING' ||
    logical?.type === 'DECIMAL' ||
    logical?.type === 'UUID'
  )
}

const select = (metadata: FileMetaData, { columns: asked, idColumn, geometryColumn }: GeoParquetSelection, sink: FeatureSink): Selected => {
  const { geometry, others } = geometryColumnOf(metadata, geometryColumn)
  const all = topColumns(metadata.schema)
  const hidden = new Set([geometry.name, ...others, geometry.covering?.xmin[0]])
  const named = [...(asked ?? []), ...(idColumn === undefined ? [] : [idColumn])]
  const missing = named.find(name => !all.some(column => column.name === name))

  if (missing !== undefined) {
    const names = all.map(column => column.name).join(', ')

    throw new Error(`No column "${missing}". The file's are: ${names.slice(0, 256)}.`)
  }

  const wanted = asked === undefined ? undefined : new Set(named)
  const columns = all.filter(column => !hidden.has(column.name) && (wanted === undefined || wanted.has(column.name)))
  // A nested column has no type of its own
  const readable = columns.filter(column => column.type === undefined || isText(column))

  for (let index = readable.length; index < columns.length; index++) {
    sink.warn('binary', count => `${count} binary ${count === 1 ? 'column is' : 'columns are'} left out.`)
  }

  return { geometry, columns: readable.map(column => column.name), idColumn }
}

const checkSize = (group: RowGroup, names: Set<string>): void => {
  let bytes = 0

  for (const { meta_data: chunk } of group.columns) {
    if (names.has(chunk?.path_in_schema[0] ?? '')) bytes += Number(chunk!.total_uncompressed_size)
  }

  if (bytes > MOST_GROUP_BYTES || Number(group.num_rows) > MOST_ROWS) {
    throw new Error('a row group is too large to read in a browser. Write the file with smaller row groups.')
  }
}

const featureOf = (value: unknown, properties: Record<string, unknown>, idColumn: string | undefined, sink: FeatureSink): GeoJsonFeature[] => {
  if (value !== null && value !== undefined && !(value instanceof Uint8Array)) throw new Error('the geometry column does not hold WKB.')

  const geometries = value instanceof Uint8Array ? readWkb(value) : []

  if (geometries.length > 1) {
    sink.warn('collection', count => `${count} ${count === 1 ? 'geometry collection' : 'geometry collections'} became one feature for each member.`)
  }

  return (geometries.length === 0 ? [null] : (geometries as Geometry[])).map(geometry => {
    const feature: GeoJsonFeature = { type: 'Feature', properties, geometry }
    const id = idColumn === undefined ? undefined : properties[idColumn]

    if (typeof id === 'string' || typeof id === 'number') feature.id = id

    return feature
  })
}

const readRows = async (
  scan: ParquetScan,
  { geometry, columns, idColumn }: Selected,
  range: { rowStart: number; rowEnd: number },
  reading: { reprojector: Reprojector; sink: FeatureSink },
): Promise<void> => {
  const shapes = await scan.readColumn({ column: geometry.name, ...range })
  const values = await Promise.all(columns.map(column => scan.readColumn({ column, ...range })))

  for (let row = 0; row < range.rowEnd - range.rowStart; row++) {
    const properties = Object.fromEntries(columns.map((name, index) => [name === '__proto__' ? '_proto_' : name, jsonValue(values[index]![row])]))

    for (const feature of featureOf(shapes[row], properties, idColumn, reading.sink)) await reading.reprojector.append(feature)
  }
}

const reprojectorOf = ({ system, box }: GeometryColumn, { projects, bounds }: GeoParquetOptions, sink: FeatureSink): Reprojector => {
  const projected = projects === 'every' || (projects === 'foreign' && system?.kind === 'foreign')

  if (!projected && system?.kind === 'foreign') throw notBuiltIn(system)

  if (!projected && system === undefined) {
    if (box?.some(value => Math.abs(value) > 360) === true) {
      throw new Error('The file does not know its coordinate system and its coordinates are not degrees. Pass projection.')
    }

    sink.warn('no-crs', () => 'The file does not know its coordinate system: the coordinates are read as longitude and latitude on WGS 84.')
  }

  const keep = bounds === undefined ? undefined : (feature: GeoJsonFeature) => meets(feature, bounds)

  return new Reprojector(sink, { system, projected, keep })
}

const read = async (file: Blob, options: GeoParquetOptions, sink: FeatureSink, signal?: AbortSignal): Promise<void> => {
  const buffer = asyncBufferFromBlob(file)
  const metadata = await parquetMetadataAsync(buffer, { geoparquet: false })
  const selected = select(metadata, options, sink)
  const { geometry, columns } = selected
  const names = new Set([geometry.name, ...columns])
  const scan = await parquetScan({ file: buffer, metadata, columns: [...names], geoparquet: false, utf8: false, parsers: PARSERS, compressors })
  const reprojector = reprojectorOf(geometry, options, sink)
  // Statistics are in the file's coordinates, which only say something about the bounds when they are degrees
  const covering = geometry.system?.kind === 'degrees' && options.projects !== 'every' ? geometry.covering : undefined
  let rowStart = 0
  let rows = 0

  for (const group of metadata.row_groups) {
    signal?.throwIfAborted()
    const range = { rowStart, rowEnd: rowStart + Number(group.num_rows) }

    rowStart = range.rowEnd
    if (covering !== undefined && options.bounds !== undefined && !mayMeet(group, covering, options.bounds)) continue

    checkSize(group, names)
    rows += range.rowEnd - range.rowStart
    if (rows > MOST_ROWS) throw new Error(`more than ${MOST_ROWS} rows, too many to read in a browser. Pass bounds, or cut the file down.`)

    await readRows(scan, selected, range, { reprojector, sink })
  }

  await reprojector.flush()
}

/** @internal */
export const parseGeoParquet: FeatureParser<GeoParquetOptions> = async (file, options, sink, signal) => {
  try {
    await read(file, options, sink, signal)
  } catch (error) {
    signal?.throwIfAborted()

    throw new Error(`GeoParquet: ${messageOf(error)}`, { cause: error })
  }
}
