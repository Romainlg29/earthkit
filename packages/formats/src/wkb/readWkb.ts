import type { Geometry, Position } from 'geojson'

/** Deeper than any real collection. */
const DEEPEST = 8

const TYPE_NAMES = [undefined, 'Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection'] as const

interface Cursor {
  view: DataView
  at: number
}

/** How one geometry's numbers are laid out. */
interface Layout {
  little: boolean
  /** Numbers per position. */
  size: number
  hasZ: boolean
}

const short = (): never => {
  throw new RangeError('a geometry ends early.')
}

const uint32 = (cursor: Cursor, little: boolean): number => {
  if (cursor.at + 4 > cursor.view.byteLength) short()

  cursor.at += 4

  return cursor.view.getUint32(cursor.at - 4, little)
}

/** A count of items of at least `bytes` each, which the value must have room for. */
const countOf = (cursor: Cursor, little: boolean, bytes: number): number => {
  const count = uint32(cursor, little)

  if (count * bytes > cursor.view.byteLength - cursor.at) short()

  return count
}

const positionAt = (cursor: Cursor, { little, size, hasZ }: Layout): Position => {
  const { view, at } = cursor

  if (at + 8 * size > view.byteLength) short()

  cursor.at += 8 * size
  const x = view.getFloat64(at, little)
  const y = view.getFloat64(at + 8, little)

  return hasZ ? [x, y, view.getFloat64(at + 16, little)] : [x, y]
}

const lineAt = (cursor: Cursor, layout: Layout): Position[] => {
  const count = countOf(cursor, layout.little, 8 * layout.size)
  const positions: Position[] = []

  for (let index = 0; index < count; index++) positions.push(positionAt(cursor, layout))

  return positions
}

const ringsAt = (cursor: Cursor, layout: Layout): Position[][] => {
  const count = countOf(cursor, layout.little, 4)
  const rings: Position[][] = []

  for (let index = 0; index < count; index++) rings.push(lineAt(cursor, layout))

  return rings
}

interface Header {
  type: (typeof TYPE_NAMES)[number]
  layout: Layout
}

// Both ISO types (1001 is a Z point) and PostGIS's flags
const headerAt = (cursor: Cursor): Header => {
  if (cursor.at >= cursor.view.byteLength) short()

  const little = cursor.view.getUint8(cursor.at++) === 1
  const stored = uint32(cursor, little)

  if (stored & 0x20000000) uint32(cursor, little)

  const code = stored & 0x0fffffff
  const dimensions = Math.floor(code / 1000)
  const hasZ = (stored & 0x80000000) !== 0 || dimensions === 1 || dimensions === 3
  const hasM = (stored & 0x40000000) !== 0 || dimensions === 2 || dimensions === 3

  return { type: TYPE_NAMES[code % 1000], layout: { little, size: 2 + Number(hasZ) + Number(hasM), hasZ } }
}

/** A multi geometry's members, each with a header of its own. */
const membersAt = (cursor: Cursor, little: boolean, depth: number): (Geometry | undefined)[] => {
  const count = countOf(cursor, little, 5)
  const members: (Geometry | undefined)[] = []

  for (let index = 0; index < count; index++) {
    for (const member of geometriesAt(cursor, depth + 1)) members.push(member)
  }

  return members
}

const MEMBER_TYPES = { MultiPoint: 'Point', MultiLineString: 'LineString', MultiPolygon: 'Polygon' } as const

const geometriesAt = (cursor: Cursor, depth: number): (Geometry | undefined)[] => {
  const { type, layout } = headerAt(cursor)

  if (type === undefined) throw new RangeError('a geometry of a kind that is not read, such as a curve.')

  if (type === 'Point') {
    const coordinates = positionAt(cursor, layout)

    // `POINT EMPTY` is two NaN
    return Number.isNaN(coordinates[0]) && Number.isNaN(coordinates[1]) ? [] : [{ type, coordinates }]
  }

  if (type === 'LineString') {
    const coordinates = lineAt(cursor, layout)

    return coordinates.length === 0 ? [] : [{ type, coordinates }]
  }

  if (type === 'Polygon') {
    const coordinates = ringsAt(cursor, layout)

    return coordinates.length === 0 ? [] : [{ type, coordinates }]
  }

  if (depth >= DEEPEST) throw new RangeError('collections nested too deeply.')

  const members = membersAt(cursor, layout.little, depth)

  if (type === 'GeometryCollection') return members

  const coordinates = members.flatMap(member => (member?.type === MEMBER_TYPES[type] ? [member.coordinates] : []))

  return coordinates.length === 0 ? [] : [{ type, coordinates } as Geometry]
}

/**
 * The geometries of a WKB value: one, several for a collection, or none for an empty one. M values are not read.
 * @internal
 */
export const readWkb = (bytes: Uint8Array): (Geometry | undefined)[] =>
  geometriesAt({ view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), at: 0 }, 0)
