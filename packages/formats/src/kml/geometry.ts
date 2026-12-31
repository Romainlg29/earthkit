import type { Position } from 'geojson'

import type { FeatureSink } from '../features/sink.js'
import type { KmlNode } from './node.js'

/** A Point, LineString or Polygon of a placemark. A track's lines have times.
 * @internal */
export interface Part {
  type: 'LineString' | 'Point' | 'Polygon'
  coordinates: Position | Position[] | Position[][]
  times?: (string | null)[]
}

/** @internal */
export interface GeometryReading {
  parts: Part[]
  heightOffsetMeters: number
  sink: FeatureSink
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

/** What each height gets added, or undefined when KML ignores it: there is no terrain here to add it to. */
const offsetOf = (node: KmlNode, { heightOffsetMeters }: GeometryReading): number | undefined =>
  node.value('altitudeMode') === 'absolute' ? heightOffsetMeters : undefined

/** Reads one geometry's positions, and notes the heights it leaves out. */
interface Heights {
  offset: number | undefined
  dropped: boolean
}

const positionOf = (tuple: string[], heights: Heights): Position => {
  const longitude = DECIMAL.test(tuple[0] ?? '') ? Number(tuple[0]) : Number.NaN
  const latitude = DECIMAL.test(tuple[1] ?? '') ? Number(tuple[1]) : Number.NaN

  if (tuple.length > 3 || !(Math.abs(longitude) <= 360 && Math.abs(latitude) <= 90)) {
    throw new Error(`"${tuple.join(',').slice(0, 64)}" is not a longitude, latitude and altitude.`)
  }

  const height = tuple[2] === undefined || tuple[2] === '' ? Number.NaN : Number(tuple[2])

  if (!Number.isFinite(height)) return [longitude, latitude]

  if (heights.offset !== undefined) return [longitude, latitude, height + heights.offset]

  heights.dropped ||= height !== 0

  return [longitude, latitude]
}

/** Whether whitespace after `token` is inside a tuple: some writers put spaces around the commas. */
const continues = (token: string, next: string): boolean => {
  if (next.startsWith(',')) return true

  // `1,2,` before `3,4` is a whole tuple with a separator; `2.35,` or `2.35,48.85,` before `0` is not
  return token.endsWith(',') && (!next.includes(',') || token.indexOf(',') === token.length - 1)
}

const tuplesOf = (text: string): string[][] => {
  const tokens = text.split(/\s+/)
  const tuples: string[][] = []
  let tuple = ''

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!
    const next = tokens[index + 1]

    tuple += token
    if (next !== undefined && continues(token, next)) continue

    tuples.push((tuple.endsWith(',') ? tuple.slice(0, -1) : tuple).split(','))
    tuple = ''
  }

  return tuples
}

const positionsOf = (node: KmlNode, heights: Heights): Position[] => {
  const text = node.value('coordinates')

  return text === '' ? [] : tuplesOf(text).map(tuple => positionOf(tuple, heights))
}

/** Closes a ring that is not, and drops one that encloses nothing. */
const closed = (ring: Position[]): Position[] | undefined => {
  const first = ring[0]
  const last = ring.at(-1)

  if (first === undefined || last === undefined) return undefined

  if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first])

  return ring.length < 4 ? undefined : ring
}

const ringsOf = (polygon: KmlNode, heights: Heights): Position[][] => {
  const rings = (boundary: string): (Position[] | undefined)[] =>
    polygon.children
      .filter(child => child.name === boundary)
      .flatMap(child => child.children.filter(ring => ring.name === 'LinearRing'))
      .map(ring => closed(positionsOf(ring, heights)))
  const [outer] = rings('outerBoundaryIs')

  if (outer === undefined) return []

  return [outer, ...rings('innerBoundaryIs').filter(ring => ring !== undefined)]
}

/** A `gx:Track`: a `when` per `coord`, which holds `longitude latitude height`. */
const trackOf = (track: KmlNode, heights: Heights): Part => {
  const whens = track.children.filter(child => child.name === 'when')
  const coordinates: Position[] = []
  const times: (string | null)[] = []
  let index = 0

  for (const child of track.children) {
    if (child.name !== 'coord') continue

    const text = child.text.trim()

    // An empty coordinate is a moment without a fix: its time goes with it
    if (text !== '') {
      coordinates.push(positionOf(text.split(/\s+/), heights))
      times.push(textOrNull(whens[index]))
    }

    index++
  }

  return { type: 'LineString', coordinates, times }
}

const textOrNull = (node: KmlNode | undefined): string | null => {
  const text = node?.text.trim() ?? ''

  return text === '' ? null : text
}

const addShape = (node: KmlNode, heights: Heights, { parts, sink }: GeometryReading): void => {
  const { name } = node

  if (name === 'Point') {
    const [position] = positionsOf(node, heights)

    if (position !== undefined) parts.push({ type: 'Point', coordinates: position })
  } else if (name === 'Polygon') {
    const rings = ringsOf(node, heights)

    if (rings.length > 0) parts.push({ type: 'Polygon', coordinates: rings })
    else sink.warn('empty-polygon', count => `${count} polygons without three corners are left out.`)
  } else {
    const part: Part = name === 'Track' ? trackOf(node, heights) : { type: 'LineString', coordinates: positionsOf(node, heights) }

    if (part.coordinates.length > 1) parts.push(part)
    else sink.warn('short-line', count => `${count} lines with fewer than two points are left out.`)
  }
}

const addPart = (node: KmlNode, reading: GeometryReading): void => {
  const heights: Heights = { offset: offsetOf(node, reading), dropped: false }

  addShape(node, heights, reading)
  if (heights.dropped) {
    reading.sink.warn('relative-height', count => `${count} geometries have heights that are not absolute altitudes, which are left out.`)
  }
}

const GEOMETRIES = new Set(['LineString', 'LinearRing', 'Point', 'Polygon', 'Track'])

/**
 * Adds the geometries under a placemark, a MultiGeometry or a MultiTrack to `reading.parts`.
 * @internal
 */
export const readGeometry = (node: KmlNode, reading: GeometryReading): void => {
  for (const child of node.children) {
    if (child.name === 'MultiGeometry' || child.name === 'MultiTrack') readGeometry(child, reading)
    else if (GEOMETRIES.has(child.name)) addPart(child, reading)
    else if (child.name === 'Model') reading.sink.warn('model', count => `${count} 3D models are left out.`)
  }
}
