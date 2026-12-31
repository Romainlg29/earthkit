import type { Feature, Geometry } from 'geojson'

/** @internal */
export type GeoJsonFeature = Feature<Geometry | null>

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const wgs84Name = /^(?:(?:OGC:)?CRS84|EPSG:4326|urn:(?:x-)?ogc:def:crs:(?:OGC:[\d.]*:CRS84|EPSG:[\d.]*:4326))$/i
const wgs84Identifier = /^https?:\/\/www\.opengis\.net\/(?:def\/crs\/(?:OGC\/[\d.]+\/CRS84|EPSG\/[\d.]+\/4326)|gml\/srs\/epsg\.xml#4326)$/i

const crsName = (crs: unknown): string | undefined => {
  if (typeof crs === 'string') return crs

  if (!isObject(crs) || !isObject(crs.properties)) return undefined

  const { type, properties } = crs

  if (type === 'name' && typeof properties.name === 'string') return properties.name

  if (type === 'EPSG' && typeof properties.code === 'number') return `EPSG:${properties.code}`

  return undefined
}

// A malformed declaration can itself be a huge tree. Never stringify it just to build a diagnostic.
const describeCrs = (crs: unknown): string => {
  if (isObject(crs)) {
    if (isObject(crs.properties)) {
      if (typeof crs.properties.name === 'string') return crs.properties.name

      if (typeof crs.properties.href === 'string') return crs.properties.href
    }

    if (typeof crs.name === 'string') return crs.name

    if (typeof crs.type === 'string') return crs.type
  }

  return crs === null || typeof crs === 'number' ? String(crs) : '(invalid declaration)'
}

/** @internal */
export const checkCrs = (value: object): void => {
  if (!('crs' in value)) return

  const name = crsName(value.crs)

  if (name !== undefined && (wgs84Name.test(name) || wgs84Identifier.test(name))) return

  const label = name ?? describeCrs(value.crs)
  const preview = label.length > 128 ? `${label.slice(0, 128)}…` : label

  throw new Error(`Unsupported CRS ${preview}. Reproject to WGS 84 (EPSG:4326, longitude first) before using GeoJSON.`)
}

const checkCoordinates = (value: unknown, levels: number): void => {
  if (!Array.isArray(value)) throw new Error('Provide GeoJSON coordinates as nested arrays of positions.')

  if (levels > 0) {
    for (let index = 0; index < value.length; index++) checkCoordinates(value[index], levels - 1)

    return
  }

  if (value.length < 2) throw new Error('Give each position at least a longitude and latitude.')

  for (let index = 0; index < value.length; index++) {
    if (!Number.isFinite(value[index])) throw new Error('Use finite numbers for all GeoJSON coordinates, including heights.')
  }
}

const levelsOf = (type: unknown): number => {
  switch (type) {
    case 'Point':
      return 0
    case 'LineString':
    case 'MultiPoint':
      return 1
    case 'Polygon':
    case 'MultiLineString':
      return 2
    case 'MultiPolygon':
      return 3
    default:
      throw new Error('Provide a GeoJSON geometry, Feature or FeatureCollection with a valid type.')
  }
}

const isEmpty = (value: unknown): boolean => Array.isArray(value) && value.length === 0

/**
 * False for a geometry with empty coordinates, such as PostGIS's `POINT EMPTY`: RFC 7946 lets a reader take it for null.
 * @internal
 */
export const hasPositions = (geometry: Geometry): boolean => !isEmpty(geometry.type === 'GeometryCollection' ? geometry.geometries : geometry.coordinates)

/** @internal */
export const checkGeometry = (value: unknown): Geometry => {
  if (!isObject(value)) throw new Error('Use a GeoJSON geometry or null for a feature without one.')

  checkCrs(value)
  if (value.type === 'GeometryCollection') {
    if (!Array.isArray(value.geometries)) throw new Error('Give a GeometryCollection a geometries array.')

    for (const child of value.geometries) checkGeometry(child)
  } else if (value.type !== 'Point' || !isEmpty(value.coordinates)) checkCoordinates(value.coordinates, levelsOf(value.type))

  return value as unknown as Geometry
}

/** @internal */
export const checkId = (id: unknown): void => {
  if (id === undefined || typeof id === 'string') return

  if (!Number.isFinite(id)) throw new Error('Use a string or finite number for the feature id.')

  if (Number.isInteger(id) && !Number.isSafeInteger(id)) throw new Error('Use a string for a feature id outside the safe integer range to keep every digit.')
}

/** @internal */
export const readFeature = (value: unknown): GeoJsonFeature => {
  if (!isObject(value) || value.type !== 'Feature') throw new Error('Use a GeoJSON Feature for each item in features.')

  checkCrs(value)
  // Some exporters write a missing id as null, which GeoJSON does not allow
  if (value.id === null) delete value.id

  checkId(value.id)

  if (value.properties != null && !isObject(value.properties)) throw new Error('Use an object or null for feature properties.')

  // Only the fresh result of JSON.parse reaches here. Supply the two required members for incomplete records.
  value.properties ??= null
  value.geometry ??= null
  if (value.geometry !== null) checkGeometry(value.geometry)

  return value as unknown as GeoJsonFeature
}
