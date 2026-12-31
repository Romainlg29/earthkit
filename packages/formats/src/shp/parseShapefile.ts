import type { Geometry, Position } from 'geojson'

import { systemOfWkt, type CoordinateSystem, type SystemKind } from '../crs/coordinateSystem.js'
import type { Projects } from '../crs/project.js'
import { messageOf } from '../errors.js'
import { positionOf } from '../features/position.js'
import type { FeatureParser, FeatureSink } from '../features/sink.js'
import type { GeoJsonFeature } from '../validate.js'
import { BlobReader } from './blobReader.js'
import { readDbfHeader, readDbfRecord, type Dbf } from './dbf.js'
import { shapefilesOf, textOf, type ShapefileParts } from './files.js'
import { shapeOf, type Shape } from './geometry.js'

/** Which attributes become properties, and how the file is read. */
export interface ShapefileSelection {
  /** The attributes to keep, to save memory on wide files. All by default. */
  columns?: string[]
  /** An attribute that gives each feature its `id`. */
  idColumn?: string
  /** The attributes' text encoding, when `.cpg` and the `.dbf` header do not name the right one. */
  encoding?: string
  /** The one shapefile to read of a zip that holds several, by its name without `.shp`. */
  layer?: string
}

/** @internal */
export interface ShapefileOptions extends ShapefileSelection {
  /** Whether the app gave a projection, and for which systems. */
  projects?: Projects
}

const HEADER_BYTES = 100
const FILE_CODE = 9994
/** Positions converted at once. */
const BATCH_POSITIONS = 4096
const EARTH_RADIUS_METERS = 6_378_137
/** More than a page can hold; a small zip of empty shapes can claim far more. */
const MOST_FEATURES = 5_000_000

interface Reading {
  sink: FeatureSink
  system: (CoordinateSystem & { kind: SystemKind }) | undefined
  /** Whether the app's projection converts this file. */
  projected: boolean
  pending: GeoJsonFeature[]
  positions: Position[]
}

const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const collect = (coordinates: unknown, positions: Position[]): void => {
  const list = coordinates as unknown[]

  if (typeof list[0] === 'number') positions.push(list as Position)
  else for (const item of list) collect(item, positions)
}

const coordinatesOf = (geometry: Geometry): unknown => (geometry as { coordinates: unknown }).coordinates

const toDegrees = (position: Position, x: number, y: number): void => {
  const [longitude, latitude, height] = positionOf(x, y, position[2] ?? Number.NaN)

  position[0] = longitude!
  position[1] = latitude!
  if (height === undefined) position.length = 2
}

const unproject = (position: Position): void => {
  const x = (position[0]! / EARTH_RADIUS_METERS) * (180 / Math.PI)
  const y = (2 * Math.atan(Math.exp(position[1]! / EARTH_RADIUS_METERS)) - Math.PI / 2) * (180 / Math.PI)

  toDegrees(position, x, y)
}

/** Converts the gathered positions with the app's projection, and drops the geometries it could not place. */
const project = async (reading: Reading): Promise<void> => {
  const { positions, pending, sink, system } = reading

  if (positions.length === 0) return

  const xy = new Float64Array(2 * positions.length)

  for (let index = 0; index < positions.length; index++) {
    xy[2 * index] = positions[index]![0]!
    xy[2 * index + 1] = positions[index]![1]!
  }

  const converted = await sink.project!(xy, system ?? { name: '', code: null, definition: null })
  const lost = new Set<Position>()

  for (let index = 0; index < positions.length; index++) {
    const longitude = converted[2 * index]!
    const latitude = converted[2 * index + 1]!

    if (Number.isFinite(longitude) && Number.isFinite(latitude)) toDegrees(positions[index]!, longitude, latitude)
    else lost.add(positions[index]!)
  }

  if (lost.size === 0) return

  for (const feature of pending) {
    if (feature.geometry === null) continue

    const own: Position[] = []

    collect(coordinatesOf(feature.geometry as Geometry), own)
    if (own.some(position => lost.has(position))) {
      feature.geometry = null
      sink.warn('projection', count => `${count} ${count === 1 ? 'geometry' : 'geometries'} could not be projected.`)
    }
  }
}

const flush = async (reading: Reading): Promise<void> => {
  await project(reading)
  for (const feature of reading.pending) {
    const wait = reading.sink.add(feature)

    if (wait !== undefined) await wait
  }

  reading.pending = []
  reading.positions = []
}

/** Longitude and latitude from what the file holds, without the app's projection. */
const convert = (feature: GeoJsonFeature, { system, sink }: Reading): void => {
  const positions: Position[] = []

  collect(coordinatesOf(feature.geometry as Geometry), positions)
  if (positions.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) {
    feature.geometry = null
    sink.warn('nan', count => `${count} ${count === 1 ? 'geometry has' : 'geometries have'} coordinates that are not numbers.`)

    return
  }

  for (const position of positions) {
    if (system?.kind === 'mercator') unproject(position)
    else toDegrees(position, position[0]!, position[1]!)
  }
}

const append = async (reading: Reading, feature: GeoJsonFeature): Promise<void> => {
  if (feature.geometry !== null) {
    if (reading.projected) collect(coordinatesOf(feature.geometry as Geometry), reading.positions)
    else convert(feature, reading)
  }

  reading.pending.push(feature)
  if (!reading.projected || reading.positions.length >= BATCH_POSITIONS) await flush(reading)
}

/** Where each record starts and how long it says it is, from `.shx` or by walking the `.shp`. */
class Records {
  protected index = 0
  protected offset = HEADER_BYTES
  protected used = 0

  constructor(
    protected readonly shp: BlobReader,
    protected readonly shx: BlobReader | undefined,
    /** Where the `.shp` header says the file ends; bytes past it are not records. */
    protected readonly end: number,
  ) {}

  async next(): Promise<Uint8Array | undefined> {
    let offset = this.offset

    if (this.shx !== undefined) {
      const at = HEADER_BYTES + 8 * this.index

      if (at + 8 > this.shx.size) return undefined

      offset = viewOf(await this.shx.read(at, 8)).getUint32(0, false) * 2
    } else if (offset + 8 > this.end) return undefined

    const length = viewOf(await this.shp.read(offset, 8)).getUint32(4, false) * 2

    // An index that names one record over and over would otherwise read without end
    this.used += 8 + length
    if (this.used > this.shp.size) throw new RangeError('the records overlap each other.')

    this.index++
    this.offset = offset + 8 + length

    return this.shp.read(offset + 8, length)
  }
}

const boxFitsDegrees = (header: DataView): boolean =>
  Math.abs(header.getFloat64(36, true)) <= 180 &&
  Math.abs(header.getFloat64(52, true)) <= 180 &&
  Math.abs(header.getFloat64(44, true)) <= 90 &&
  Math.abs(header.getFloat64(60, true)) <= 90

const readingOf = async (parts: ShapefileParts, header: DataView, { projects }: ShapefileOptions, sink: FeatureSink): Promise<Reading> => {
  const wkt = await textOf(parts.prj)
  const system = wkt === undefined || wkt === '' ? undefined : systemOfWkt(wkt)
  const projected = projects === 'every' || (projects === 'foreign' && (system === undefined ? !boxFitsDegrees(header) : system.kind === 'foreign'))

  if (!projected && system?.kind === 'foreign') {
    throw new Error(
      `The coordinate system "${system.name}" is not built in. Pass projection, such as \`({ definition }) => proj4(definition)\`, or reproject the file with ogr2ogr -t_srs EPSG:4326.`,
    )
  }

  if (!projected && system === undefined) {
    if (!boxFitsDegrees(header)) throw new Error('There is no .prj file and the coordinates are not degrees. Choose the .prj file too, or pass projection.')

    sink.warn('no-prj', () => 'There is no .prj file: the coordinates are read as longitude and latitude on WGS 84.')
  }

  return { sink, system, projected, pending: [], positions: [] }
}

const readerOf = async (open: (() => Promise<Blob>) | undefined): Promise<BlobReader | undefined> =>
  open === undefined ? undefined : new BlobReader(await open())

const geometryOf = ({ geometry, skipped }: Shape, sink: FeatureSink): Geometry | null => {
  for (let index = 0; index < skipped; index++) {
    sink.warn('short', count => `${count} ${count === 1 ? 'line or ring has' : 'lines or rings have'} too few points and will not show.`)
  }

  if (geometry === undefined) sink.warn('patch', count => `${count} 3D patch ${count === 1 ? 'shape is' : 'shapes are'} left out.`)

  return geometry ?? null
}

const checkColumns = (dbf: Dbf | undefined, { columns, idColumn }: ShapefileSelection): Set<string> | undefined => {
  const named = [...(columns ?? []), ...(idColumn === undefined ? [] : [idColumn])]
  const names = dbf?.fields.map(field => field.name) ?? []
  const missing = named.find(name => !names.includes(name))

  if (missing !== undefined) {
    throw new Error(
      dbf === undefined
        ? `No column "${missing}": there is no .dbf file. Choose it with the .shp file.`
        : `No column "${missing}". The file's are: ${names.join(', ').slice(0, 256)}.`,
    )
  }

  return columns === undefined ? undefined : new Set(named)
}

interface Attributes {
  reader: BlobReader | undefined
  dbf: Dbf | undefined
  wanted: Set<string> | undefined
}

const propertiesOf = async ({ reader, dbf, wanted }: Attributes, index: number, sink: FeatureSink): Promise<Record<string, unknown> | undefined> => {
  if (reader === undefined || dbf === undefined) return {}

  if (index >= dbf.records || dbf.headerBytes + (index + 1) * dbf.recordBytes > reader.size) {
    sink.warn('rows', count => `${count} ${count === 1 ? 'shape has' : 'shapes have'} no row in the .dbf file.`)

    return {}
  }

  return readDbfRecord(await reader.read(dbf.headerBytes + index * dbf.recordBytes, dbf.recordBytes), dbf, wanted, sink)
}

/** A record's feature, or undefined when its row is marked as deleted. */
const featureOf = async (
  content: Uint8Array,
  index: number,
  attributes: Attributes & { idColumn: string | undefined },
  sink: FeatureSink,
): Promise<GeoJsonFeature | undefined> => {
  const geometry = geometryOf(shapeOf(content), sink)
  const properties = await propertiesOf(attributes, index, sink)

  if (properties === undefined) return undefined

  const feature: GeoJsonFeature = { type: 'Feature', properties, geometry }
  const id = attributes.idColumn === undefined ? undefined : properties[attributes.idColumn]

  if (typeof id === 'string' || typeof id === 'number') feature.id = id

  return feature
}

/** What the layers of one read share. */
interface Run {
  signal: AbortSignal | undefined
  shapes: number
}

const readLayer = async (parts: ShapefileParts, options: ShapefileOptions, sink: FeatureSink, run: Run): Promise<void> => {
  const shp = new BlobReader(await parts.shp())
  const header = viewOf((await shp.read(0, HEADER_BYTES)).slice())

  if (header.getInt32(0, false) !== FILE_CODE) throw new Error('not a .shp file. Choose a .shp file or a zipped shapefile.')

  const shx = await readerOf(parts.shx)
  const table = await readerOf(parts.dbf)
  const dbf = table === undefined ? undefined : await readDbfHeader(table, { encoding: options.encoding, cpg: await textOf(parts.cpg) }, sink)
  const attributes = { reader: table, dbf, wanted: checkColumns(dbf, options), idColumn: options.idColumn }
  const reading = await readingOf(parts, header, options, sink)
  const declared = header.getUint32(24, false) * 2
  const records = new Records(shp, shx, declared >= HEADER_BYTES ? Math.min(declared, shp.size) : shp.size)

  for (let index = 0; ; index++) {
    run.signal?.throwIfAborted()

    try {
      const content = await records.next()

      if (content === undefined) break

      run.shapes++
      if (run.shapes > MOST_FEATURES) throw new Error(`more than ${MOST_FEATURES} shapes, too many to read in a browser. Cut the file down first.`)

      const feature = await featureOf(content, index, attributes, sink)

      if (feature !== undefined) await append(reading, feature)
    } catch (error) {
      throw new Error(`at record ${index + 1}: ${messageOf(error)}`, { cause: error })
    }
  }

  await flush(reading)
}

/** @internal */
export const parseShapefile: FeatureParser<ShapefileOptions, Blob | readonly File[]> = async (input, options, sink, signal) => {
  try {
    const found = await shapefilesOf(input)
    const wanted = options.layer?.toLowerCase()
    const layers = wanted === undefined ? found : found.filter(parts => parts.name.toLowerCase() === wanted)

    if (layers.length === 0) {
      throw new Error(
        `No shapefile "${options.layer}". The file's are: ${found
          .map(parts => parts.name)
          .join(', ')
          .slice(0, 256)}.`,
      )
    }

    const run = { signal, shapes: 0 }

    for (const parts of layers) {
      sink.layer(parts.name)
      await readLayer(parts, options, sink, run)
    }
  } catch (error) {
    signal?.throwIfAborted()

    throw new Error(`Shapefile: ${messageOf(error)}`, { cause: error })
  }
}
