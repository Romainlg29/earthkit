import type { Geometry } from 'geojson'

import type { FeatureSink } from '../features/sink.js'
import type { GeoJsonFeature } from '../validate.js'
import { plainText } from './description.js'
import { readGeometry, type Part } from './geometry.js'
import type { KmlNode } from './node.js'
import { normalStyleOf, styleOf, type Simplestyle, type StyleSheet } from './styles.js'

/** A placemark that is read, and the folder it is in.
 * @internal */
export interface Placemark {
  node: KmlNode
  folder: string
}

/** What turns a placemark into features.
 * @internal */
export interface PlacemarkReading {
  sink: FeatureSink
  styles: StyleSheet
  /** The types a Schema declares for its fields, by `schema id` and field name. */
  types: Map<string, string>
  heightOffsetMeters: number
  keepDescriptionHtml: boolean
}

const NUMERIC_TYPES = new Set(['int', 'uint', 'short', 'ushort', 'float', 'double'])

const typed = (text: string, type: string | undefined): boolean | number | string => {
  if (type === 'bool') {
    const lower = text.toLowerCase()

    if (lower === '1' || lower === 'true') return true

    return lower === '0' || lower === 'false' ? false : text
  }

  const value = type !== undefined && NUMERIC_TYPES.has(type) && text !== '' ? Number(text) : Number.NaN

  // A long integer stays text, to keep every digit
  return Number.isFinite(value) && (type === 'float' || type === 'double' || Number.isSafeInteger(value) || !Number.isInteger(value)) ? value : text
}

interface Data {
  properties: Map<string, unknown>
  reading: PlacemarkReading
}

const addData = (node: KmlNode, data: Data, schema = ''): void => {
  const { properties, reading } = data

  for (const child of node.children) {
    const name = child.attributes.get('name')

    if (child.name === 'SchemaData') addData(child, data, (child.attributes.get('schemaUrl') ?? '').replace(/^.*#/, ''))
    else if (child.name === 'SimpleArrayData') reading.sink.warn('arrays', count => `${count} per-point data arrays are left out.`)
    else if (name !== undefined && child.name === 'Data') properties.set(name, child.value('value'))
    else if (name !== undefined && child.name === 'SimpleData') properties.set(name, typed(child.text.trim(), reading.types.get(`${schema}\n${name}`)))
  }
}

/** Elements of a placemark that become a property of the same name. */
const TEXTS = new Map([
  ['address', 'address'],
  ['phoneNumber', 'phoneNumber'],
  ['Snippet', 'snippet'],
])

/** Sets the properties that have a value. */
const setAll = (properties: Map<string, unknown>, values: [string, string][]): void => {
  for (const [name, value] of values) if (value !== '') properties.set(name, value)
}

const propertiesOf = ({ node, folder }: Placemark, reading: PlacemarkReading, style: Simplestyle): Map<string, unknown> => {
  const properties = new Map<string, unknown>(style)
  const data = node.child('ExtendedData')

  if (data !== undefined) addData(data, { properties, reading })

  for (const [element, property] of TEXTS) {
    const value = node.value(element)

    if (value !== '') properties.set(property, value)
  }

  const description = node.value('description')
  const span = node.child('TimeSpan')

  setAll(properties, [
    ['name', node.value('name')],
    ['description', reading.keepDescriptionHtml ? description : plainText(description)],
    ['time', node.child('TimeStamp')?.value('when') ?? ''],
    ['begin', span?.value('begin') ?? ''],
    ['end', span?.value('end') ?? ''],
  ])

  if (node.value('visibility') === '0') properties.set('visibility', false)

  if (folder !== '') properties.set('folder', folder)

  return properties
}

// One geometry per feature: a GeometryCollection is something the map's tables cannot hold
const geometryOf = (type: Part['type'], parts: Part[]): Geometry => {
  if (parts.length === 1) return { type, coordinates: parts[0]!.coordinates } as Geometry

  return { type: `Multi${type}`, coordinates: parts.map(part => part.coordinates) } as Geometry
}

/**
 * One feature, or one per kind of geometry when a placemark mixes points, lines and polygons.
 * @internal
 */
export const featuresOf = (placemark: Placemark, reading: PlacemarkReading): GeoJsonFeature[] => {
  const { node } = placemark
  const inline = node.child('Style')
  // The placemark's own style overrides the shared one
  const shared = reading.styles.styleAt(node.value('styleUrl')) ?? normalStyleOf(node.child('StyleMap'), reading.styles)
  const style = new Map([...(shared ?? []), ...(inline === undefined ? [] : styleOf(inline))])
  const properties = propertiesOf(placemark, reading, style)
  const parts: Part[] = []
  const id = node.attributes.get('id')

  readGeometry(node, { parts, heightOffsetMeters: reading.heightOffsetMeters, sink: reading.sink })

  const types = [...new Set(parts.map(part => part.type))]

  if (types.length > 1) reading.sink.warn('mixed', count => `${count} placemarks mix kinds of geometry and became one feature for each.`)

  return (types.length === 0 ? [undefined] : types).map(type => {
    const own = parts.filter(part => part.type === type)
    const values = new Map(properties)

    if (own.some(part => part.times?.some(time => time !== null) === true)) {
      const times = own.map(part => part.times ?? part.coordinates.map(() => null))

      values.set('coordinateProperties', { times: times.length === 1 ? times[0] : times })
    }

    const feature: GeoJsonFeature = {
      type: 'Feature',
      properties: Object.fromEntries(values),
      geometry: type === undefined ? null : geometryOf(type, own),
    }

    if (id !== undefined && types.length < 2) feature.id = id

    return feature
  })
}
