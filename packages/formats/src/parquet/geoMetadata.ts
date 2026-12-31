import type { FileMetaData, SchemaElement } from 'hyparquet'

import { systemOfProjJson, type CoordinateSystem, type ProjJson, type SystemKind } from '../crs/coordinateSystem.js'

/** The column paths of a feature's own box, which lets whole row groups be passed over.
 * @internal */
export interface Covering {
  xmin: string[]
  ymin: string[]
  xmax: string[]
  ymax: string[]
}

/** @internal */
export interface GeometryColumn {
  name: string
  /** Undefined when the file says its system is unknown. */
  system: (CoordinateSystem & { kind: SystemKind }) | undefined
  covering: Covering | undefined
  /** `[west, south, east, north]` of the whole column, in its system. */
  box: number[] | undefined
}

interface GeoColumn {
  encoding?: string
  crs?: ProjJson | null
  covering?: { bbox?: Covering }
  bbox?: number[]
}

interface Geo {
  primary_column?: string
  columns?: Record<string, GeoColumn>
}

const CRS84: ProjJson = { type: 'GeographicCRS', name: 'WGS 84 (CRS84)', id: { authority: 'OGC', code: 'CRS84' } }

/** The top-level columns of a schema, which is a flat list of a tree.
 * @internal */
export const topColumns = (schema: SchemaElement[]): SchemaElement[] => {
  const columns: SchemaElement[] = []
  let skip = 0

  for (let index = 1; index < schema.length; index++) {
    const element = schema[index]!

    if (skip === 0) columns.push(element)
    else skip--

    skip += element.num_children ?? 0
  }

  return columns
}

const geoOf = (metadata: FileMetaData): Geo | undefined => {
  const text = metadata.key_value_metadata?.find(({ key }) => key === 'geo')?.value

  if (text === undefined) return undefined

  try {
    return JSON.parse(text) as Geo
  } catch (error) {
    throw new Error('the `geo` metadata is not JSON.', { cause: error })
  }
}

const isNative = ({ logical_type: type }: SchemaElement): boolean => type?.type === 'GEOMETRY' || type?.type === 'GEOGRAPHY'

const parsed = (text: string): ProjJson | undefined => {
  try {
    return JSON.parse(text) as ProjJson
  } catch {
    return undefined
  }
}

// A native column names a system by a string: a code, PROJJSON itself, or `projjson:` and a key of the file's metadata
const nativeSystem = ({ logical_type: type }: SchemaElement, metadata: FileMetaData): GeometryColumn['system'] => {
  const crs = (type as { crs?: string } | undefined)?.crs

  if (crs === undefined || /^(?:OGC:CRS84|EPSG:4326)$/i.test(crs)) return systemOfProjJson(CRS84)

  const key = /^projjson:(.+)$/i.exec(crs)?.[1]
  const text = key === undefined ? crs : (metadata.key_value_metadata?.find(entry => entry.key === key)?.value ?? '')
  const json = text.startsWith('{') ? parsed(text) : undefined

  if (json !== undefined) return systemOfProjJson(json)

  return { name: crs.slice(0, 256), code: crs.slice(0, 64), definition: crs, kind: 'foreign' }
}

const columnOf = (element: SchemaElement, metadata: FileMetaData, meta: GeoColumn | undefined): GeometryColumn => {
  const { name } = element

  if (meta === undefined) return { name, system: nativeSystem(element, metadata), covering: undefined, box: undefined }

  if (meta.encoding !== 'WKB') {
    throw new Error(`the geometry is encoded as ${String(meta.encoding).slice(0, 32)}. Only WKB is read: write the file with WKB geometry.`)
  }

  // A system left out is CRS84; null says it is unknown
  const crs = meta.crs === undefined ? CRS84 : meta.crs
  const system = crs === null ? undefined : systemOfProjJson(crs)

  return { name, system, covering: meta.covering?.bbox, box: meta.bbox }
}

/**
 * The geometry column to read, from GeoParquet's `geo` metadata or else Parquet's own geometry type, and every other
 * geometry column.
 * @internal
 */
export const geometryColumnOf = (metadata: FileMetaData, asked: string | undefined): { geometry: GeometryColumn; others: string[] } => {
  const columns = topColumns(metadata.schema)
  const geo = geoOf(metadata)
  const listed = Object.keys(geo?.columns ?? {})
  const found = [...listed, ...columns.filter(column => isNative(column) && !listed.includes(column.name)).map(column => column.name)]
  const name = asked ?? geo?.primary_column ?? found[0]
  const element = columns.find(column => column.name === name)

  if (name === undefined || element === undefined || !found.includes(name)) {
    if (found.length === 0) throw new Error('there is no geometry column, so this is not a GeoParquet file.')

    throw new Error(`No geometry column "${name}". The file's are: ${found.join(', ').slice(0, 256)}.`)
  }

  return { geometry: columnOf(element, metadata, geo?.columns?.[name]), others: found.filter(other => other !== name) }
}
