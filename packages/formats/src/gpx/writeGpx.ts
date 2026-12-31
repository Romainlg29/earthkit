import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'

import { writeParts } from '../writeParts.js'
import { escapeXml } from '../xml/escapeXml.js'

/** How to label and interrupt a write. */
export interface WriteGpxOptions {
  /** The program's name in the file. Defaults to `earthkit`. */
  creator?: string
  /** Subtracted from every height, to give elevations above sea level again. Defaults to 0. */
  heightOffsetMeters?: number
  /** Stop between pieces. The promise rejects with the signal's reason. */
  signal?: AbortSignal
}

// The schema's name, which nothing fetches
// oxlint-disable-next-line earthkit/no-hardcoded-urls -- an XML namespace is an identifier
const NAMESPACE = 'http://www.topografix.com/GPX/1/1'
// In the order GPX's schema gives them
const BEFORE_LINK = ['name', 'cmt', 'desc', 'src']

const element = (name: string, value: unknown): string =>
  value === undefined || value === null || value === '' ? '' : `<${name}>${escapeXml(String(value as string | number))}</${name}>`

const textElements = (properties: Record<string, unknown>, names: string[]): string => names.map(name => element(name, properties[name])).join('')

interface Written {
  time: unknown
  offset: number
  /** Elements that follow the time. */
  inner?: string
}

const pointOf = (tag: string, position: Position, { time, offset, inner = '' }: Written): string => {
  const [longitude, latitude, height] = position

  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || (height !== undefined && !Number.isFinite(height))) {
    throw new Error('Use finite numbers for all coordinates and heights.')
  }

  const elevation = height === undefined ? '' : element('ele', height - offset)

  return `<${tag} lat="${latitude}" lon="${longitude}">${elevation}${element('time', time)}${inner}</${tag}>\n`
}

const waypoints = function* ({ geometry, properties }: Feature<Geometry | null>, offset: number): Generator<string> {
  const values = properties ?? {}
  const inner = textElements(values, [...BEFORE_LINK, 'sym', 'type'])
  const positions = geometry?.type === 'Point' ? [geometry.coordinates] : geometry?.type === 'MultiPoint' ? geometry.coordinates : []

  for (const position of positions) yield pointOf('wpt', position, { time: values.time, offset, inner })
}

const linesOf = (geometry: Geometry | null): Position[][] => {
  if (geometry?.type === 'LineString') return [geometry.coordinates]

  return geometry?.type === 'MultiLineString' ? geometry.coordinates : []
}

const timesOf = (properties: Record<string, unknown>, lines: number): unknown[][] => {
  const times = (properties.coordinateProperties as { times?: unknown[] } | undefined)?.times ?? []

  return lines === 1 && !Array.isArray(times[0]) ? [times] : (times as unknown[][])
}

/** A route has one line; anything else with lines is a track. */
const lineElement = function* (feature: Feature<Geometry | null>, route: boolean, offset: number): Generator<string> {
  const properties = feature.properties ?? {}
  const lines = linesOf(feature.geometry)
  const times = timesOf(properties, lines.length)

  yield `${route ? '<rte>' : '<trk>'}${textElements(properties, [...BEFORE_LINK, 'type'])}\n`
  for (let line = 0; line < lines.length; line++) {
    if (!route) yield '<trkseg>\n'

    for (let index = 0; index < lines[line]!.length; index++) {
      yield pointOf(route ? 'rtept' : 'trkpt', lines[line]![index]!, { time: times[line]?.[index], offset })
    }

    if (!route) yield '</trkseg>\n'
  }

  yield route ? '</rte>\n' : '</trk>\n'
}

const isRoute = ({ geometry, properties }: Feature<Geometry | null>): boolean => geometry?.type === 'LineString' && properties?.gpxType === 'route'

const document = function* (features: Feature<Geometry | null>[], creator: string, offset: number): Generator<string> {
  yield `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="${escapeXml(creator)}" xmlns="${NAMESPACE}">\n`
  // The schema wants every waypoint, then every route, then every track
  for (const feature of features) yield* waypoints(feature, offset)

  for (const feature of features) if (isRoute(feature)) yield* lineElement(feature, true, offset)

  for (const feature of features) if (!isRoute(feature) && linesOf(feature.geometry).length > 0) yield* lineElement(feature, false, offset)

  yield '</gpx>\n'
}

/**
 * Export a GeoJSON collection as a GPX 1.1 Blob: points become waypoints, lines tracks (or routes, with
 * `properties.gpxType === 'route'`), with their `name`, `cmt`, `desc`, `type` and times. GPX holds no areas, so polygons
 * are refused.
 *
 * @example
 * ```ts
 * import { writeGpx } from '@earthkit/formats/gpx'
 * import type { FeatureCollection, LineString } from 'geojson'
 *
 * declare const walks: FeatureCollection<LineString>
 * const file = await writeGpx(walks)
 * ```
 */
export const writeGpx = async (
  data: FeatureCollection<Geometry | null>,
  { creator = 'earthkit', heightOffsetMeters = 0, signal }: WriteGpxOptions = {},
): Promise<Blob> => {
  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error('Pass a GeoJSON FeatureCollection to writeGpx.')

  for (const { geometry } of data.features) {
    if (geometry !== null && !/^(?:Multi)?(?:Point|LineString)$/.test(geometry.type)) {
      throw new Error(`GPX holds points and lines, not a ${geometry.type}. Leave it out or turn its outline into a line.`)
    }
  }

  const blob = await writeParts(document(data.features, creator, heightOffsetMeters), 'application/gpx+xml', signal)

  return blob
}
