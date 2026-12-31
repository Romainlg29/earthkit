import type { Geometry } from 'geojson'

import { systemOfWkt } from '../crs/coordinateSystem.js'
import { isProjected, type Projects } from '../crs/project.js'
import { Reprojector } from '../crs/reproject.js'
import { messageOf } from '../errors.js'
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
/** More than a page can hold; a small zip of empty shapes can claim far more. */
const MOST_FEATURES = 5_000_000

const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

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

const reprojectorOf = async (parts: ShapefileParts, header: DataView, { projects }: ShapefileOptions, sink: FeatureSink): Promise<Reprojector> => {
  const wkt = await textOf(parts.prj)
  const system = wkt === undefined || wkt === '' ? undefined : systemOfWkt(wkt)
  // Without a .prj, coordinates that are not degrees can only be a map grid
  const projected = system === undefined ? projects === 'every' || (projects === 'foreign' && !boxFitsDegrees(header)) : isProjected(system, projects)

  if (!projected && system === undefined) {
    if (!boxFitsDegrees(header)) throw new Error('There is no .prj file and the coordinates are not degrees. Choose the .prj file too, or pass projection.')

    sink.warn('no-prj', () => 'There is no .prj file: the coordinates are read as longitude and latitude on WGS 84.')
  }

  return new Reprojector(sink, { system, projected })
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
  const reprojector = await reprojectorOf(parts, header, options, sink)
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

      if (feature !== undefined) await reprojector.append(feature)
    } catch (error) {
      throw new Error(`at record ${index + 1}: ${messageOf(error)}`, { cause: error })
    }
  }

  await reprojector.flush()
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
