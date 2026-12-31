import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'

import { writeParts } from '../writeParts.js'
import { dateTimeOf } from '../xml/dateTime.js'
import { escapeXml } from '../xml/escapeXml.js'
import { zipKml } from './kmz.js'

/** What to write, and how to interrupt. */
export interface WriteKmlOptions {
  /** Write a KMZ archive, which is smaller, instead of a KML document. */
  compressed?: boolean
  /** Write `description` as the HTML it is, such as one read with `keepDescriptionHtml`. By default it is text. */
  descriptionHtml?: boolean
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
// What `xsd:ID` takes, among the ids a file is likely to hold
const XML_ID = /^[A-Za-z_][\w.-]*$/
const DATE = /^\d{4}(?:-\d\d(?:-\d\d)?)?$/

const text = (name: string, value: unknown): string =>
  value === undefined || value === null || value === ''
    ? ''
    : `<${name}>${escapeXml(typeof value === 'object' ? JSON.stringify(value) : String(value as boolean | number | string))}</${name}>`

/** The properties a placemark writes as elements; the others become its data. */
type Used = Set<string>

// KML writes aabbggrr; GeoJSON tools `#rrggbb` or `#rgb`, and an opacity
const color = (values: Record<string, unknown>, key: string, used: Used): string => {
  const value = values[key]
  const hex = typeof value === 'string' ? /^#(?:([\da-f]{3})|([\da-f]{6}))$/i.exec(value) : null

  if (hex === null) return ''

  const rgb = hex[2] ?? hex[1]!.replaceAll(/./g, '$&$&')
  const opacity = key === 'marker-color' ? 1 : Number(values[`${key}-opacity`] ?? 1)
  const alpha = Math.round(Math.min(Math.max(Number.isFinite(opacity) ? opacity : 1, 0), 1) * 255)

  used.add(key).add(`${key}-opacity`)

  return `<color>${alpha.toString(16).padStart(2, '0')}${rgb.slice(4)}${rgb.slice(2, 4)}${rgb.slice(0, 2)}</color>`
}

/** `<fill>0</fill>` or `<outline>0</outline>` for an invisible one without a colour: KML's default is visible. */
const hidden = (values: Record<string, unknown>, key: string, element: string, used: Used): string => {
  if (values[`${key}-opacity`] !== 0) return ''

  used.add(`${key}-opacity`)

  return `<${element}>0</${element}>`
}

const styleElement = (values: Record<string, unknown>, used: Used): string => {
  const marker = color(values, 'marker-color', used)
  const width = typeof values['stroke-width'] === 'number' && Number.isFinite(values['stroke-width']) ? values['stroke-width'] : undefined

  if (width !== undefined) used.add('stroke-width')

  const line = color(values, 'stroke', used) + text('width', width)
  const poly = color(values, 'fill', used) + hidden(values, 'fill', 'fill', used) + hidden(values, 'stroke', 'outline', used)
  const style =
    (marker === '' ? '' : `<IconStyle>${marker}</IconStyle>`) +
    (line === '' ? '' : `<LineStyle>${line}</LineStyle>`) +
    (poly === '' ? '' : `<PolyStyle>${poly}</PolyStyle>`)

  return style === '' ? '' : `<Style>${style}</Style>`
}

interface Writing {
  offset: number
  descriptionHtml: boolean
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
// Without heights a line follows the ground, or Google Earth draws it straight through hills
const lie = (positions: Position[]): string => altitude(positions) || '<tessellate>1</tessellate>'

const coordinates = (positions: Position[], writing: Writing): string =>
  `<coordinates>${positions.map(position => tupleOf(position, writing, ',')).join(' ')}</coordinates>`

const line = (positions: Position[], writing: Writing): string => `<LineString>${lie(positions)}${coordinates(positions, writing)}</LineString>`

const ring = (boundary: string, positions: Position[], writing: Writing): string =>
  `<${boundary}><LinearRing>${coordinates(positions, writing)}</LinearRing></${boundary}>`

const polygon = (rings: Position[][], writing: Writing): string => {
  const [outer = [], ...inner] = rings

  return `<Polygon>${lie(outer)}${ring('outerBoundaryIs', outer, writing)}${inner.map(hole => ring('innerBoundaryIs', hole, writing)).join('')}</Polygon>`
}

const multi = (parts: string[]): string => `<MultiGeometry>${parts.join('')}</MultiGeometry>`

const track = (positions: Position[], times: unknown[], writing: Writing): string => {
  const whens = positions.map((_position, index) => `<when>${dateTimeOf(times[index]) ?? ''}</when>`)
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

// What `TimeStamp` and `TimeSpan` take: a date and time, or less of a date
const whenOf = (value: unknown): string | undefined =>
  typeof value === 'string' && DATE.test(value) && Number.isFinite(Date.parse(value)) ? value : dateTimeOf(value)

const moment = (element: string, property: string, values: Record<string, unknown>, used: Used): string => {
  const when = whenOf(values[property])

  if (when === undefined) return ''

  used.add(property)

  return `<${element}>${when}</${element}>`
}

/** A file holds a moment or a span, not both. */
const timeElement = (values: Record<string, unknown>, used: Used): string => {
  const stamp = moment('when', 'time', values, used)

  if (stamp !== '') return `<TimeStamp>${stamp}</TimeStamp>`

  const span = moment('begin', 'begin', values, used) + moment('end', 'end', values, used)

  return span === '' ? '' : `<TimeSpan>${span}</TimeSpan>`
}

// A viewer shows a description as HTML, so text is escaped as HTML
const descriptionElement = (value: unknown, html: boolean): string => {
  if (typeof value !== 'string' || html) return text('description', value)

  return text('description', value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\n', '<br>'))
}

const shapeOf = (geometry: Geometry | null, times: unknown, writing: Writing): string => {
  if (geometry === null) return ''

  return (Array.isArray(times) ? tracks(geometry, times, writing) : undefined) ?? geometryElement(geometry, writing)
}

const placemark = ({ geometry, properties, id }: Feature<Geometry | null>, writing: Writing): string => {
  const values = properties ?? {}
  const times = (values.coordinateProperties as { times?: unknown } | undefined)?.times
  const used: Used = new Set(['coordinateProperties', 'name', 'description'])
  const stamp = timeElement(values, used)
  const style = styleElement(values, used)

  if (values.visibility === false) used.add('visibility')

  const data = Object.keys(values)
    .filter(key => !used.has(key) && values[key] !== undefined && values[key] !== null)
    .map(key => `<Data name="${escapeXml(key)}">${text('value', values[key]) || '<value/>'}</Data>`)
  const identifier = id === undefined ? '' : String(id)

  // An id XML cannot hold is kept as data instead
  if (identifier !== '' && !XML_ID.test(identifier) && values.id === undefined) data.push(`<Data name="id">${text('value', identifier)}</Data>`)

  return [
    XML_ID.test(identifier) ? `<Placemark id="${identifier}">` : '<Placemark>',
    text('name', values.name),
    values.visibility === false ? '<visibility>0</visibility>' : '',
    descriptionElement(values.description, writing.descriptionHtml),
    stamp,
    style,
    data.length === 0 ? '' : `<ExtendedData>${data.join('')}</ExtendedData>`,
    shapeOf(geometry, times, writing),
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
  { compressed = false, descriptionHtml = false, heightOffsetMeters = 0, signal }: WriteKmlOptions = {},
): Promise<Blob> => {
  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error('Pass a GeoJSON FeatureCollection to writeKml.')

  const kml = await writeParts(documentOf(data.features, { offset: heightOffsetMeters, descriptionHtml }), 'application/vnd.google-earth.kml+xml', signal)

  if (!compressed) return kml

  const kmz = await zipKml(kml)

  signal?.throwIfAborted()

  return kmz
}
