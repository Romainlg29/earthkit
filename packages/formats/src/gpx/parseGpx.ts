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

/** Descriptions, which a number does not make a sensor value. */
const TEXT_FIELDS = new Set(['name', 'cmt', 'desc', 'src', 'sym', 'type'])
// Not `Number()` alone, which takes `0x10`
const DECIMAL = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s*$/
/** Each name makes an array as long as its track, so a hostile file cannot have thousands. */
const MOST_SENSORS = 64
/** The element a point of each kind sits in, and how deep the point is. */
const POINT_PARENTS = new Map([
  ['trkpt', { parent: 'trkseg', depth: 4 }],
  ['rtept', { parent: 'rte', depth: 3 }],
])

const numberOf = (text: string | undefined): number | undefined => {
  const value = text !== undefined && DECIMAL.test(text) ? Number(text) : Number.NaN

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
  /** How deep the point's own element is, to tell its children from their descendants. */
  protected pointDepth = 0
  protected characters = ''
  protected readonly sensors = new Set<string>()
  protected points = 0
  protected badPoint: string | undefined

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
    } else if (this.entry !== undefined) this.openInside(name, attributes, line)
  }

  protected openInside(name: string, attributes: Map<string, string>, line: number): void {
    const parent = this.path.at(-2)

    if (name === 'link' && this.path.length === 3) this.addLink(attributes)
    else if (name === 'trkseg' && parent === 'trk' && this.path.length === 3) this.entry!.segments.push([])
    else if (this.isPoint(name, parent)) this.startPoint(attributes, line)
  }

  protected isPoint(name: string, parent: string | undefined): boolean {
    const place = POINT_PARENTS.get(name)

    return place !== undefined && place.parent === parent && place.depth === this.path.length
  }

  /** Fails a file whose points are all unreadable, rather than giving nothing. */
  finish(): void {
    if (this.points === 0 && this.badPoint !== undefined) throw new Error(this.badPoint)
  }

  text(text: string): void {
    this.characters += text
  }

  close(name: string): void {
    this.path.pop()
    const value = this.characters.trim()

    this.characters = ''
    if (this.entry === undefined) return

    const depth = this.path.length

    if (depth === 1 && name === this.entry.element) this.endEntry()
    else if (this.point !== undefined && depth === this.pointDepth - 1 && POINT_PARENTS.has(name)) this.endPoint()
    else if (value !== '') this.addValue(name, value)
  }

  /** A link of the waypoint, route or track itself is an attribute, unlike its other descriptions. The first is kept. */
  protected addLink(attributes: Map<string, string>): void {
    const href = attributes.get('href')

    if (href !== undefined && !this.entry!.properties.has('link')) this.entry!.properties.set('link', href)
  }

  protected startPoint(attributes: Map<string, string>, line: number): void {
    const longitude = numberOf(attributes.get('lon'))
    const latitude = numberOf(attributes.get('lat'))

    this.pointDepth = this.path.length
    if (longitude === undefined || latitude === undefined || Math.abs(longitude) > 360 || Math.abs(latitude) > 90) {
      this.badPoint ??= `GPX at line ${line}: give each point a lat from -90 to 90 and a lon from -180 to 180.`
      this.sink.warn('bad-point', count => `${count} points without a valid position are left out.`)

      return
    }

    this.points++
    this.point = { position: [longitude, latitude], time: null, values: new Map() }
  }

  protected endPoint(): void {
    this.entry!.segments.at(-1)?.push(this.point!)
    this.point = undefined
  }

  protected addValue(name: string, value: string): void {
    const { point, entry, path } = this

    if (point !== undefined && path.length >= this.pointDepth) this.addPointValue(point, name, value)
    else if (path.length === 2) entry!.properties.set(name, value)
  }

  protected addPointValue(point: Point, name: string, value: string): void {
    const own = this.path.length === this.pointDepth
    const waypoint = this.entry!.element === 'wpt'

    if (own && name === 'ele') this.addElevation(point, value)
    else if (own && name === 'time') point.time = value
    else if (waypoint) {
      if (own) this.entry!.properties.set(name, value)
    } else if (own || this.path.includes('extensions')) this.addSensor(point, name, value)
  }

  /** A number beside a point's position, such as `speed` or a heart rate. */
  protected addSensor(point: Point, name: string, value: string): void {
    const number = numberOf(value)

    // `times` is taken
    if (number === undefined || name === 'times' || TEXT_FIELDS.has(name)) return

    if (!this.sensors.has(name) && this.sensors.size === MOST_SENSORS) {
      this.sink.warn('sensors', () => `Only ${MOST_SENSORS} kinds of values per point are kept.`)

      return
    }

    this.sensors.add(name)
    point.values.set(name, number)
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
      // Its position was unreadable, and is counted in a warning
      if (this.point === undefined) {
        this.entry = undefined

        return
      }

      const { position, time } = this.point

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
  handler.finish()
}
