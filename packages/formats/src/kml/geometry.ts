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

/** Undefined for a height that does not count: KML ignores it when clamping, and offers no terrain to add it to. */
const heightsOf = (node: KmlNode, { heightOffsetMeters, sink }: GeometryReading): number | undefined => {
  const mode = node.value('altitudeMode')

  if (mode === 'absolute') return heightOffsetMeters

  if (mode !== '' && mode !== 'clampToGround') {
    sink.warn('relative-height', count => `${count} geometries give heights relative to the ground or sea floor, which are left out.`)
  }

  return undefined
}

const positionOf = (tuple: string[], offset: number | undefined): Position => {
  const longitude = DECIMAL.test(tuple[0] ?? '') ? Number(tuple[0]) : Number.NaN
  const latitude = DECIMAL.test(tuple[1] ?? '') ? Number(tuple[1]) : Number.NaN

  if (!(Math.abs(longitude) <= 360 && Math.abs(latitude) <= 90)) {
    throw new Error(`"${tuple.join(',').slice(0, 64)}" is not a longitude and latitude.`)
  }

  const height = tuple[2] === undefined || tuple[2] === '' ? Number.NaN : Number(tuple[2])

  return offset === undefined || !Number.isFinite(height) ? [longitude, latitude] : [longitude, latitude, height + offset]
}

const positionsOf = (node: KmlNode, offset: number | undefined): Position[] => {
  // Some writers put spaces after the commas
  const text = node.value('coordinates').replaceAll(/,\s+/g, ',')

  return text === '' ? [] : text.split(/\s+/).map(tuple => positionOf(tuple.split(','), offset))
}

const ringsOf = (polygon: KmlNode, offset: number | undefined): Position[][] => {
  const rings = (boundary: string): Position[][] =>
    polygon.children
      .filter(child => child.name === boundary)
      .flatMap(child => child.children.filter(ring => ring.name === 'LinearRing'))
      .map(ring => positionsOf(ring, offset))
  const outer = rings('outerBoundaryIs')

  if (outer.length === 0 || outer[0]!.length === 0) return []

  return [outer[0]!, ...rings('innerBoundaryIs').filter(ring => ring.length > 0)]
}

/** A `gx:Track`: a `when` per `coord`, which holds `longitude latitude height`. */
const trackOf = (track: KmlNode, offset: number | undefined): Part => {
  const whens = track.children.filter(child => child.name === 'when')
  const coordinates: Position[] = []
  const times: (string | null)[] = []
  let index = 0

  for (const child of track.children) {
    if (child.name !== 'coord') continue

    const text = child.text.trim()

    // An empty coordinate is a moment without a fix: its time goes with it
    if (text !== '') {
      coordinates.push(positionOf(text.split(/\s+/), offset))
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

const addPart = (node: KmlNode, reading: GeometryReading): void => {
  const offset = heightsOf(node, reading)
  const { name } = node

  if (name === 'Point') {
    const [position] = positionsOf(node, offset)

    if (position !== undefined) reading.parts.push({ type: 'Point', coordinates: position })
  } else if (name === 'Polygon') {
    const rings = ringsOf(node, offset)

    if (rings.length > 0) reading.parts.push({ type: 'Polygon', coordinates: rings })
  } else {
    const part: Part = name === 'Track' ? trackOf(node, offset) : { type: 'LineString', coordinates: positionsOf(node, offset) }

    if (part.coordinates.length > 1) reading.parts.push(part)
    else reading.sink.warn('short-line', count => `${count} lines with fewer than two points are left out.`)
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
