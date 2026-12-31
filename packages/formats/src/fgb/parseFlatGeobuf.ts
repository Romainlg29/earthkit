import type { Geometry } from 'geojson'

import { messageOf } from '../errors.js'
import type { FeatureParser, FeatureSink } from '../features/sink.js'
import { readChunks } from '../features/readChunks.js'
import type { GeoJsonFeature } from '../validate.js'
import { FlatTable } from './flatBuffer.js'
import { Frames } from './frames.js'
import { geometriesOf } from './geometry.js'
import { columnsOf, readProperties, type Column } from './properties.js'

/** Which columns become properties. */
export interface FlatGeobufColumns {
  /** The columns to keep, to save memory on wide files. All by default. */
  columns?: string[]
  /** A column that gives each feature its `id`. */
  idColumn?: string
}

/** Each node of the spatial index is a box of four doubles and an offset. */
const NODE_BYTES = 40

const indexBytes = (features: number, nodeSize: number): number => {
  if (features === 0 || nodeSize === 0) return 0

  let count = features
  let nodes = features

  do {
    count = Math.ceil(count / Math.max(nodeSize, 2))
    nodes += count
  } while (count !== 1)

  return nodes * NODE_BYTES
}

interface Header {
  geometryType: number
  columns: Column[]
  /** The columns to keep, all when undefined. */
  wanted: Set<string> | undefined
  features: number
}

// A geographic WGS 84 definition without an EPSG code: not projected or rotated, from Greenwich, on the WGS 84 datum
const isWgs84Definition = (wkt: string): boolean => {
  if (!/^\s*GEOG(?:CS|CRS)/i.test(wkt) || /BASEGEOGCRS|DERIVINGCONVERSION/i.test(wkt)) return false

  const meridian = /PRIMEM\[\s*"[^"]*"\s*,\s*([^,\]]+)/i.exec(wkt)?.[1]
  const datum = /(?:DATUM|ENSEMBLE)\[\s*"([^"]*)"/i.exec(wkt)?.[1] ?? ''

  return Number(meridian ?? 0) === 0 && /^(?:D_)?(?:WGS[ _]?(?:19)?84|World Geodetic System 1984)/i.test(datum)
}

const checkCrs = (crs: FlatTable | undefined): void => {
  if (crs === undefined) return

  const code = crs.int32(1)
  const organisation = crs.string(0).toUpperCase()
  const wkt = crs.string(4)
  // 4979 is WGS 84 with heights above the ellipsoid
  const known = (code === 4326 || code === 4979) && (organisation === '' || organisation === 'EPSG')

  if (!known && !(code === 0 && (wkt === '' || isWgs84Definition(wkt)))) {
    throw new Error(`Unsupported CRS ${organisation}:${code}. Reproject to WGS 84 (EPSG:4326), for example with ogr2ogr -t_srs EPSG:4326.`)
  }
}

const readHeader = (bytes: Uint8Array, { columns: asked, idColumn }: FlatGeobufColumns): { header: Header; indexSize: number } => {
  const table = FlatTable.root(bytes)

  checkCrs(table.table(10))
  const wanted = asked === undefined ? undefined : new Set(idColumn === undefined ? asked : [...asked, idColumn])
  const columns = columnsOf(table, 7, wanted)
  const named = idColumn === undefined ? (asked ?? []) : [...(asked ?? []), idColumn]
  // A file without header columns gives each feature its own
  const missing = columns.length === 0 ? undefined : named.find(name => !columns.some(column => column.name === name))

  if (missing !== undefined) {
    const names = columns.map(column => column.name).join(', ')

    throw new Error(`No column "${missing}". The file's are: ${names.slice(0, 256)}.`)
  }

  const features = table.uint64(8)

  return { header: { geometryType: table.uint8(2), columns, wanted, features }, indexSize: indexBytes(features, table.uint16(9, 16)) }
}

const featuresOf = (bytes: Uint8Array, header: Header, idColumn: string | undefined, sink: FeatureSink): GeoJsonFeature[] => {
  const table = FlatTable.root(bytes)
  const geometry = table.table(0)
  const own = table.vector(2, 4).length > 0
  const properties: Record<string, unknown> = {}
  const geometries = geometry === undefined ? [] : geometriesOf(geometry, header.geometryType, { bytes: bytes.length })

  readProperties(table.bytes(1), own ? columnsOf(table, 2, header.wanted) : header.columns, properties, () =>
    sink.warn('binary', count => `${count} binary ${count === 1 ? 'value is' : 'values are'} left out.`),
  )

  const known = geometries.filter(value => value !== undefined)

  if (known.length < geometries.length) {
    sink.warn('curve', count => `${count} curved or unknown ${count === 1 ? 'geometry is' : 'geometries are'} left out.`)
  }

  if (known.length > 1) {
    sink.warn('collection', count => `${count} ${count === 1 ? 'geometry collection' : 'geometry collections'} became one feature for each member.`)
  }

  return (known.length === 0 ? [null] : (known as Geometry[])).map(value => {
    const feature: GeoJsonFeature = { type: 'Feature', properties, geometry: value }
    const id = idColumn === undefined ? undefined : properties[idColumn]

    if (typeof id === 'string' || typeof id === 'number') feature.id = id

    return feature
  })
}

/** @internal */
export const parseFlatGeobuf: FeatureParser<FlatGeobufColumns> = async (file, { columns, idColumn }, sink, signal) => {
  const frames = new Frames()
  let header: Header | undefined
  let checked = false
  let read = 0

  const next = (): GeoJsonFeature[] | undefined => {
    if (!checked) {
      const magic = frames.take(8)

      if (magic === undefined) return undefined

      // `fgb`, the major version, `fgb`, the patch version
      if (String.fromCharCode(...magic.subarray(0, 3)) !== 'fgb' || magic[3] !== 3) throw new Error('not a FlatGeobuf 3 file.')

      checked = true
    }

    const bytes = frames.takePrefixed()

    if (bytes === undefined) return undefined

    if (header === undefined) {
      const found = readHeader(bytes, { columns, idColumn })

      header = found.header
      frames.skip(found.indexSize)

      return []
    }

    read++

    return featuresOf(bytes, header, idColumn, sink)
  }

  const drain = async (): Promise<void> => {
    for (;;) {
      let features: GeoJsonFeature[] | undefined

      try {
        features = next()
      } catch (error) {
        const place = header === undefined ? '' : ` at feature ${read}`

        throw new Error(`FlatGeobuf${place}: ${messageOf(error)}`, { cause: error })
      }

      if (features === undefined) return

      for (const feature of features) {
        const wait = sink.add(feature)

        if (wait !== undefined) await wait
      }
    }
  }

  await readChunks(
    file,
    chunk => {
      frames.push(chunk)

      return drain()
    },
    signal,
  )

  if (header === undefined || frames.length > 0 || read < header.features) {
    throw new Error('FlatGeobuf: the file ends too early. Check that it is complete.')
  }
}
