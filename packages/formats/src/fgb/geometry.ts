import type { Geometry, Position } from 'geojson'

import type { FlatTable } from './flatBuffer.js'

const TYPE_NAMES = ['', 'Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection'] as const
/** Deeper than any real collection. */
const DEEPEST = 8

const positionsOf = (geometry: FlatTable, from: number, to: number): Position[] => {
  const { view } = geometry
  const xy = geometry.vector(1, 8)
  const z = geometry.vector(2, 8)
  const positions: Position[] = []

  if (to * 2 > xy.length || from > to) throw new RangeError('A geometry ends past its coordinates.')

  for (let index = from; index < to; index++) {
    const longitude = view.getFloat64(xy.start + 16 * index, true)
    const latitude = view.getFloat64(xy.start + 16 * index + 8, true)

    if (!(Math.abs(longitude) <= 360 && Math.abs(latitude) <= 90)) {
      throw new Error('Coordinates outside longitude and latitude ranges. Reproject to WGS 84 (EPSG:4326).')
    }

    const height = index < z.length ? view.getFloat64(z.start + 8 * index, true) : Number.NaN

    positions.push(Number.isFinite(height) ? [longitude, latitude, height] : [longitude, latitude])
  }

  return positions
}

/** The runs `ends` cuts the coordinates into: lines of a multi line, rings of a polygon. */
const runsOf = (geometry: FlatTable): Position[][] => {
  const ends = geometry.vector(0, 4)
  const count = geometry.vector(1, 8).length / 2

  if (ends.length === 0) return [positionsOf(geometry, 0, count)]

  const runs: Position[][] = []
  let from = 0

  for (let index = 0; index < ends.length; index++) {
    const to = geometry.view.getUint32(ends.start + 4 * index, true)

    runs.push(positionsOf(geometry, from, to))
    from = to
  }

  return runs
}

/**
 * The geometries of a feature: one, several for a collection, or none for an empty or curved one.
 * `inherited` is the header's type, which features may leave out.
 * @internal
 */
export const geometriesOf = (geometry: FlatTable, inherited: number, depth = 0): (Geometry | undefined)[] => {
  const type = TYPE_NAMES[geometry.uint8(6) || inherited]

  if (type === 'GeometryCollection' || type === 'MultiPolygon') {
    if (depth >= DEEPEST) throw new RangeError('Collections nested too deeply.')

    const members = geometry.tables(7).flatMap(part => geometriesOf(part, type === 'MultiPolygon' ? 3 : 0, depth + 1))

    if (type === 'GeometryCollection') return members

    const coordinates = members.flatMap(member => (member?.type === 'Polygon' ? [member.coordinates] : []))

    return coordinates.length === 0 ? [] : [{ type, coordinates }]
  }

  if (type === undefined) return [undefined]

  const count = geometry.vector(1, 8).length / 2

  if (count === 0) return []

  if (type === 'Point') return [{ type, coordinates: positionsOf(geometry, 0, 1)[0]! }]

  if (type === 'MultiPoint' || type === 'LineString') return [{ type, coordinates: positionsOf(geometry, 0, count) }]

  return [{ type: type as 'MultiLineString' | 'Polygon', coordinates: runsOf(geometry) }]
}
