import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'

import { writeParts } from '../writeParts.js'
import { escapeXml } from '../xml/escapeXml.js'
import { zipKml } from './kmz.js'

/** What to write, and how to interrupt. */
export interface WriteKmlOptions {
  /** Write a KMZ archive, which is smaller, instead of a KML document. */
  compressed?: boolean
  /** Subtracted from every height, to give altitudes above sea level again. Defaults to 0. */
  heightOffsetMeters?: number
  /** Stop between pieces. The promise rejects with the signal's reason. */
  signal?: AbortSignal
}

// The schema's names, which nothing fetches
// oxlint-disable-next-line earthkit/no-hardcoded-urls -- an XML namespace is an identifier
const NAMESPACE = 'http://www.opengis.net/kml/2.2'
// oxlint-disable-next-line earthkit/no-hardcoded-urls -- an XML namespace is an identifier
const TRACK_NAMESPACE = 'http://www.google.com/kml/ext/2.2'
// Written as elements of their own rather than as data
const OWN = new Set([
  'begin',
  'coordinateProperties',
  'description',
  'end',
  'fill',
  'fill-opacity',
  'marker-color',
  'name',
  'stroke',
  'stroke-opacity',
  'stroke-width',
  'time',
  'visibility',
])

const text = (name: string, value: unknown): string =>
  value === undefined || value === null || value === ''
    ? ''
    : `<${name}>${escapeXml(typeof value === 'object' ? JSON.stringify(value) : String(value as boolean | number | string))}</${name}>`

// KML writes aabbggrr; GeoJSON tools `#rrggbb` and an opacity
const color = (value: unknown, opacity: unknown): string => {
  const parts = typeof value === 'string' ? /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(value) : null

  if (parts === null) return ''

  const alpha = typeof opacity === 'number' ? Math.round(Math.min(Math.max(opacity, 0), 1) * 255) : 255

  return `<color>${alpha.toString(16).padStart(2, '0')}${parts[3]}${parts[2]}${parts[1]}</color>`
}

const styleElement = (properties: Record<string, unknown>): string => {
  const marker = color(properties['marker-color'], 1)
  const stroke = color(properties.stroke, properties['stroke-opacity'])
  const fill = color(properties.fill, properties['fill-opacity'])
  const line = stroke + text('width', properties['stroke-width'])
  const style =
    (marker === '' ? '' : `<IconStyle>${marker}</IconStyle>`) +
    (line === '' ? '' : `<LineStyle>${line}</LineStyle>`) +
    (fill === '' ? '' : `<PolyStyle>${fill}</PolyStyle>`)

  return style === '' ? '' : `<Style>${style}</Style>`
}

interface Writing {
  offset: number
}

const tupleOf = (position: Position, { offset }: Writing, separator: string): string => {
  const [longitude, latitude, height] = position

  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || (height !== undefined && !Number.isFinite(height))) {
    throw new Error('Use finite numbers for all coordinates and heights.')
  }

  const tuple = `${longitude}${separator}${latitude}`

  return height === undefined ? tuple : `${tuple}${separator}${height - offset}`
}

const altitude = (positions: Position[]): string => (positions.some(position => position.length > 2) ? '<altitudeMode>absolute</altitudeMode>' : '')

const coordinates = (positions: Position[], writing: Writing): string =>
  `<coordinates>${positions.map(position => tupleOf(position, writing, ',')).join(' ')}</coordinates>`

const line = (positions: Position[], writing: Writing): string => `<LineString>${altitude(positions)}${coordinates(positions, writing)}</LineString>`

const ring = (boundary: string, positions: Position[], writing: Writing): string =>
  `<${boundary}><LinearRing>${coordinates(positions, writing)}</LinearRing></${boundary}>`

const polygon = (rings: Position[][], writing: Writing): string => {
  const [outer = [], ...inner] = rings

  return `<Polygon>${altitude(outer)}${ring('outerBoundaryIs', outer, writing)}${inner.map(hole => ring('innerBoundaryIs', hole, writing)).join('')}</Polygon>`
}

const multi = (parts: string[]): string => `<MultiGeometry>${parts.join('')}</MultiGeometry>`

const track = (positions: Position[], times: unknown[], writing: Writing): string => {
  const whens = positions.map((_position, index) => `<when>${escapeXml(String((times[index] as string | null | undefined) ?? ''))}</when>`)
  const coords = positions.map(position => `<gx:coord>${tupleOf(position, writing, ' ')}</gx:coord>`)

  return `<gx:Track>${altitude(positions)}${whens.join('')}${coords.join('')}</gx:Track>`
}

/** A line with times is a track. */
const tracks = (geometry: Geometry, times: unknown[], writing: Writing): string | undefined => {
  if (geometry.type === 'LineString') return track(geometry.coordinates, times, writing)

  if (geometry.type !== 'MultiLineString') return undefined

  return `<gx:MultiTrack>${geometry.coordinates.map((positions, index) => track(positions, (times[index] as unknown[] | undefined) ?? [], writing)).join('')}</gx:MultiTrack>`
}

const geometryElement = (geometry: Geometry, writing: Writing): string => {
  switch (geometry.type) {
    case 'Point':
      return `<Point>${altitude([geometry.coordinates])}${coordinates([geometry.coordinates], writing)}</Point>`
    case 'LineString':
      return line(geometry.coordinates, writing)
    case 'Polygon':
      return polygon(geometry.coordinates, writing)
    case 'MultiPoint':
      return multi(geometry.coordinates.map(position => geometryElement({ type: 'Point', coordinates: position }, writing)))
    case 'MultiLineString':
      return multi(geometry.coordinates.map(positions => line(positions, writing)))
    case 'MultiPolygon':
      return multi(geometry.coordinates.map(rings => polygon(rings, writing)))
    case 'GeometryCollection':
      return multi(geometry.geometries.map(child => geometryElement(child, writing)))
  }
}

const placemark = ({ geometry, properties, id }: Feature<Geometry | null>, writing: Writing): string => {
  const values = properties ?? {}
  const times = (values.coordinateProperties as { times?: unknown } | undefined)?.times
  const data = Object.keys(values)
    .filter(key => !OWN.has(key) && values[key] !== undefined && values[key] !== null)
    .map(key => `<Data name="${escapeXml(key)}">${text('value', values[key]) || '<value/>'}</Data>`)
  const span = text('begin', values.begin) + text('end', values.end)
  const stamp = text('when', values.time)
  const shape = geometry === null ? '' : ((Array.isArray(times) ? tracks(geometry, times, writing) : undefined) ?? geometryElement(geometry, writing))

  return [
    id === undefined ? '<Placemark>' : `<Placemark id="${escapeXml(String(id))}">`,
    text('name', values.name),
    values.visibility === false ? '<visibility>0</visibility>' : '',
    text('description', values.description),
    stamp === '' ? '' : `<TimeStamp>${stamp}</TimeStamp>`,
    span === '' ? '' : `<TimeSpan>${span}</TimeSpan>`,
    styleElement(values),
    data.length === 0 ? '' : `<ExtendedData>${data.join('')}</ExtendedData>`,
    shape,
    '</Placemark>\n',
  ].join('')
}

const documentOf = function* (features: Feature<Geometry | null>[], writing: Writing): Generator<string> {
  yield `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="${NAMESPACE}" xmlns:gx="${TRACK_NAMESPACE}">\n<Document>\n`
  for (const feature of features) yield placemark(feature, writing)

  yield '</Document>\n</kml>\n'
}

/**
 * Export a GeoJSON collection as a KML Blob, or a KMZ one with `compressed`. Each feature becomes a placemark with its
 * `name`, `description`, simplestyle colours and other properties as data. Heights are written as `absolute` altitudes.
 *
 * @example
 * ```ts
 * import { writeKml } from '@earthkit/formats/kml'
 * import type { FeatureCollection, Polygon } from 'geojson'
 *
 * declare const parcels: FeatureCollection<Polygon>
 * const file = await writeKml(parcels, { compressed: true })
 * ```
 */
export const writeKml = async (
  data: FeatureCollection<Geometry | null>,
  { compressed = false, heightOffsetMeters = 0, signal }: WriteKmlOptions = {},
): Promise<Blob> => {
  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error('Pass a GeoJSON FeatureCollection to writeKml.')

  const kml = await writeParts(documentOf(data.features, { offset: heightOffsetMeters }), 'application/vnd.google-earth.kml+xml', signal)

  if (!compressed) return kml

  const kmz = await zipKml(kml)

  signal?.throwIfAborted()

  return kmz
}
