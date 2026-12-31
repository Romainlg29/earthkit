import type { Geometry, Position } from 'geojson'

import type { FeatureParser, FeatureSink } from '../features/sink.js'
import type { GeoJsonFeature } from '../validate.js'
import { readXml } from '../xml/readXml.js'
import type { XmlHandler } from '../xml/XmlTokenizer.js'

/** How to read a GPX file's heights. */
export interface GpxHeights {
  /**
   * Added to every elevation. GPX elevations are usually above sea level and earthkit's heights above the WGS 84
   * ellipsoid: pass the geoid's height there (about -110 to 90 m). Defaults to 0.
   */
  heightOffsetMeters?: number
}

/** The elements that become features. */
const KINDS = new Map([
  ['wpt', 'waypoint'],
  ['rte', 'route'],
  ['trk', 'track'],
])

interface Point {
  position: Position
  time: string | null
  /** Values from the point's extensions, such as a heart rate. */
  values: Map<string, number>
}

interface Entry {
  kind: string
  element: string
  properties: Map<string, string>
  segments: Point[][]
}

const numberOf = (text: string | undefined): number | undefined => {
  const value = text === undefined || text.trim() === '' ? Number.NaN : Number(text)

  return Number.isFinite(value) ? value : undefined
}

/** Arrays parallel to the positions of each segment: a track's times and sensor values. */
const coordinatePropertiesOf = (segments: Point[][]): Record<string, unknown> | undefined => {
  const names = new Set<string>()
  let timed = false

  for (const segment of segments) {
    for (const point of segment) {
      timed ||= point.time !== null
      for (const name of point.values.keys()) names.add(name)
    }
  }

  const columns = new Map<string, unknown>()
  const nested = <Value>(value: (point: Point) => Value): unknown => {
    const lists = segments.map(segment => segment.map(point => value(point)))

    return segments.length === 1 ? lists[0] : lists
  }

  if (timed) {
    const times = nested(point => point.time)

    columns.set('times', times)
  }

  for (const name of names) {
    const values = nested(point => point.values.get(name) ?? null)

    columns.set(name, values)
  }

  return columns.size === 0 ? undefined : Object.fromEntries(columns)
}

class GpxHandler implements XmlHandler {
  /** Finished features, waiting for the sink. */
  features: GeoJsonFeature[] = []
  protected readonly path: string[] = []
  protected entry: Entry | undefined
  protected point: Point | undefined
  protected characters = ''

  constructor(
    protected readonly sink: FeatureSink,
    protected readonly heightOffsetMeters: number,
  ) {}

  open(name: string, attributes: Map<string, string>, line: number): void {
    if (this.path.length === 0 && name !== 'gpx') throw new Error(`GPX: the root element is <${name.slice(0, 64)}>, not <gpx>. Choose a GPX file.`)

    this.path.push(name)
    this.characters = ''
    const kind = KINDS.get(name)

    if (kind !== undefined && this.path.length === 2) {
      this.entry = { kind, element: name, properties: new Map(), segments: [] }
      if (name === 'rte') this.entry.segments.push([])

      if (name === 'wpt') this.startPoint(attributes, line)
    } else if (this.entry !== undefined) {
      if (name === 'link') this.addLink(attributes)

      if (name === 'trkseg') this.entry.segments.push([])
      else if (name === 'trkpt' || name === 'rtept') this.startPoint(attributes, line)
    }
  }

  text(text: string): void {
    this.characters += text
  }

  close(name: string): void {
    this.path.pop()
    const value = this.characters.trim()

    this.characters = ''
    if (this.entry === undefined) return

    if (this.path.length === 1 && name === this.entry.element) this.endEntry()
    else if (name === 'trkpt' || name === 'rtept') this.endPoint()
    else if (value !== '') this.addValue(name, value)
  }

  /** A link of the waypoint, route or track itself is an attribute, unlike its other descriptions. */
  protected addLink(attributes: Map<string, string>): void {
    const href = this.path.length === 3 ? attributes.get('href') : undefined

    if (href !== undefined) this.entry!.properties.set('link', href)
  }

  protected startPoint(attributes: Map<string, string>, line: number): void {
    const longitude = numberOf(attributes.get('lon'))
    const latitude = numberOf(attributes.get('lat'))

    if (longitude === undefined || latitude === undefined || Math.abs(longitude) > 360 || Math.abs(latitude) > 90) {
      throw new Error(`GPX at line ${line}: give each point a lat from -90 to 90 and a lon from -180 to 180.`)
    }

    this.point = { position: [longitude, latitude], time: null, values: new Map() }
  }

  protected endPoint(): void {
    const segment = this.entry!.segments.at(-1)

    // A point outside any trkseg is not part of the track
    if (this.point !== undefined && segment !== undefined) segment.push(this.point)

    this.point = undefined
  }

  protected addValue(name: string, value: string): void {
    const { point, entry } = this
    const parent = this.path.at(-1)!

    if (point !== undefined) this.addPointValue(point, name, value)
    else if (parent === entry!.element) entry!.properties.set(name, value)
  }

  protected addPointValue(point: Point, name: string, value: string): void {
    const parent = this.path.at(-1)!

    if (parent === 'wpt' || parent === 'trkpt' || parent === 'rtept') {
      if (name === 'ele') this.addElevation(point, value)
      else if (name === 'time') point.time = value
      else if (this.entry!.element === 'wpt') this.entry!.properties.set(name, value)
    } else if (this.entry!.element !== 'wpt' && this.path.includes('extensions')) {
      const number = numberOf(value)

      if (number !== undefined) point.values.set(name, number)
    }
  }

  protected addElevation(point: Point, value: string): void {
    const height = numberOf(value)

    if (height === undefined) this.sink.warn('elevation', count => `${count} elevations are not numbers and are left out.`)
    else point.position[2] = height + this.heightOffsetMeters
  }

  protected endEntry(): void {
    const { kind, element, properties, segments } = this.entry!
    const entries: [string, unknown][] = [['gpxType', kind], ...properties]
    let geometry: Geometry | null

    if (element === 'wpt') {
      const { position, time } = this.point!

      if (time !== null) entries.push(['time', time])

      geometry = { type: 'Point', coordinates: position }
    } else {
      const lines = segments.filter(segment => segment.length > 1)

      if (lines.length < segments.length) this.sink.warn('short-segment', count => `${count} track segments with fewer than two points are left out.`)

      const coordinates = lines.map(segment => segment.map(point => point.position))
      const coordinateProperties = coordinatePropertiesOf(lines)

      if (coordinateProperties !== undefined) entries.push(['coordinateProperties', coordinateProperties])

      if (coordinates.length === 0) geometry = null
      else if (coordinates.length === 1) geometry = { type: 'LineString', coordinates: coordinates[0]! }
      else geometry = { type: 'MultiLineString', coordinates }
    }

    this.features.push({ type: 'Feature', properties: Object.fromEntries(entries), geometry })
    this.entry = undefined
    this.point = undefined
  }
}

/** @internal */
export const parseGpx: FeatureParser<GpxHeights> = async (file, { heightOffsetMeters = 0 }, sink, signal) => {
  if (!Number.isFinite(heightOffsetMeters)) throw new Error('Pass a finite number as heightOffsetMeters.')

  const handler = new GpxHandler(sink, heightOffsetMeters)
  const drain = async (): Promise<void> => {
    const { features } = handler

    handler.features = []
    for (const feature of features) {
      const wait = sink.add(feature)

      if (wait !== undefined) await wait
    }
  }

  await readXml(file, handler, { label: 'GPX', drain, signal })
}
