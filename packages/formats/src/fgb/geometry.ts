import type { Geometry, Polygon, Position } from 'geojson'

import type { FlatTable } from './flatBuffer.js'

const TYPE_NAMES = [undefined, 'Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection'] as const
/** Deeper than any real collection. */
const DEEPEST = 8

/** A latitude a hair past a pole, from a converter's rounding. */
const POLE_TOLERANCE = 1e-7

/**
 * What one feature may still make. Offsets can point many parts at the same bytes, so a few hundred of them could ask for
 * billions of positions; an honest feature never reads more than its own size.
 * @internal
 */
export interface Budget {
  bytes: number
}

const spend = (budget: Budget, bytes: number): void => {
  budget.bytes -= bytes
  if (budget.bytes < 0) throw new RangeError('A geometry repeats its own data.')
}

interface Reading {
  geometry: FlatTable
  budget: Budget
}

const positionsOf = ({ geometry, budget }: Reading, from: number, to: number): Position[] => {
  const { view } = geometry
  const xy = geometry.vector(1, 8)
  const z = geometry.vector(2, 8)
  const positions: Position[] = []

  if (to * 2 > xy.length || from > to) throw new RangeError('A geometry ends past its coordinates.')

  spend(budget, (to - from) * 16)
  for (let index = from; index < to; index++) {
    const longitude = view.getFloat64(xy.start + 16 * index, true)
    const latitude = view.getFloat64(xy.start + 16 * index + 8, true)

    if (!(Math.abs(longitude) <= 360 && Math.abs(latitude) <= 90 + POLE_TOLERANCE)) {
      throw new Error('Coordinates outside longitude and latitude ranges. Reproject to WGS 84 (EPSG:4326).')
    }

    const height = index < z.length ? view.getFloat64(z.start + 8 * index, true) : Number.NaN
    const clamped = Math.min(Math.max(latitude, -90), 90)

    positions.push(Number.isFinite(height) ? [longitude, clamped, height] : [longitude, clamped])
  }

  return positions
}

/** The runs `ends` cuts the coordinates into: lines of a multi line, rings of a polygon. */
const runsOf = (reading: Reading): Position[][] => {
  const { geometry } = reading
  const ends = geometry.vector(0, 4)
  const count = geometry.vector(1, 8).length / 2

  if (ends.length === 0) return [positionsOf(reading, 0, count)]

  // Parts can share one `ends`, and each entry makes a run.
  spend(reading.budget, ends.length * 4)

  const runs: Position[][] = []
  let from = 0

  for (let index = 0; index < ends.length; index++) {
    const to = geometry.view.getUint32(ends.start + 4 * index, true)

    runs.push(positionsOf(reading, from, to))
    from = to
  }

  if (from !== count) throw new RangeError('A geometry has coordinates that belong to no part.')

  return runs
}

/** `POINT EMPTY` is written as two NaN. */
const isEmptyPoint = ({ geometry }: Reading): boolean => {
  const { start } = geometry.vector(1, 8)

  return Number.isNaN(geometry.view.getFloat64(start, true)) && Number.isNaN(geometry.view.getFloat64(start + 8, true))
}

const simpleOf = (type: 'LineString' | 'MultiLineString' | 'MultiPoint' | 'Point' | 'Polygon', reading: Reading): Geometry[] => {
  const count = reading.geometry.vector(1, 8).length / 2

  if (count === 0 || (type === 'Point' && isEmptyPoint(reading))) return []

  if (type === 'Point') return [{ type, coordinates: positionsOf(reading, 0, 1)[0]! }]

  if (type === 'MultiPoint' || type === 'LineString') return [{ type, coordinates: positionsOf(reading, 0, count) }]

  return [{ type, coordinates: runsOf(reading) }]
}

/**
 * The geometries of a feature: one, several for a collection, or none for an empty one and undefined for a curved one.
 * `inherited` is the header's type, which features may leave out.
 * @internal
 */
export const geometriesOf = (geometry: FlatTable, inherited: number, budget: Budget, depth = 0): (Geometry | undefined)[] => {
  const type = TYPE_NAMES[geometry.uint8(6) || inherited]
  const reading = { geometry, budget }

  if (type === undefined) return [undefined]

  const parts = type === 'GeometryCollection' || type === 'MultiPolygon' ? geometry.vector(7, 4).length : 0

  // A MultiPolygon of one polygon may hold its rings itself
  if (type === 'MultiPolygon' && parts === 0) {
    return simpleOf('Polygon', reading).map(polygon => ({ type, coordinates: [(polygon as Polygon).coordinates] }))
  }

  if (type !== 'GeometryCollection' && type !== 'MultiPolygon') return simpleOf(type, reading)

  if (depth >= DEEPEST) throw new RangeError('Collections nested too deeply.')

  spend(budget, parts * 4)
  const members = geometry.tables(7).flatMap(part => geometriesOf(part, type === 'MultiPolygon' ? 3 : 0, budget, depth + 1))

  if (type === 'GeometryCollection') return members

  const coordinates = members.flatMap(member => (member?.type === 'Polygon' ? [member.coordinates] : []))

  return coordinates.length === 0 ? [] : [{ type, coordinates }]
}
