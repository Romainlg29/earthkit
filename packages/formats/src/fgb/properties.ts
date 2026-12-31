import type { FlatTable } from './flatBuffer.js'

/** @internal */
export interface Column {
  name: string
  type: number
  /** Not asked for, so only passed over. */
  skipped: boolean
}

const decoder = new TextDecoder()
// ColumnType of the schema, from Byte to Double, by size
const SIZES = [1, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8]
const STRING = 11
const JSON_TEXT = 12
const DATE_TIME = 13
const BINARY = 14

/** A property names its column with 16 bits. */
const MOST_COLUMNS = 65_536

/** @internal */
export const columnsOf = (table: FlatTable, id: number, wanted?: Set<string>): Column[] => {
  const { length } = table.vector(id, 4)
  // Many columns can point at one long name, which would be decoded for each
  let nameBytes = table.view.byteLength

  if (length > MOST_COLUMNS) throw new RangeError('More columns than a property can name.')

  return table.tables(id).map(column => {
    nameBytes -= column.vector(0, 1).length
    if (nameBytes < 0) throw new RangeError('The columns repeat their own names.')

    const name = column.string(0)

    // Assigning `__proto__` would set the prototype instead of a property
    return { name: name === '__proto__' ? '_proto_' : name, type: column.uint8(1), skipped: wanted !== undefined && !wanted.has(name) }
  })
}

const integer = (value: bigint): number | string => {
  const number = Number(value)

  return Number.isSafeInteger(number) ? number : String(value)
}

const fixed = (view: DataView, at: number, type: number): boolean | number | string | null => {
  switch (type) {
    case 0:
      return view.getInt8(at)
    case 1:
      return view.getUint8(at)
    case 2:
      return view.getUint8(at) !== 0
    case 3:
      return view.getInt16(at, true)
    case 4:
      return view.getUint16(at, true)
    case 5:
      return view.getInt32(at, true)
    case 6:
      return view.getUint32(at, true)
    case 7:
      return integer(view.getBigInt64(at, true))
    case 8:
      return integer(view.getBigUint64(at, true))
    default: {
      const value = type === 9 ? view.getFloat32(at, true) : view.getFloat64(at, true)

      return Number.isFinite(value) ? value : null
    }
  }
}

const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

const valueOf = (view: DataView, bytes: Uint8Array, { start, type }: { start: number; type: number }): unknown => {
  if (type === STRING || type === DATE_TIME) return decoder.decode(bytes)

  return type === JSON_TEXT ? jsonOf(decoder.decode(bytes)) : fixed(view, start, type)
}

/**
 * A feature's properties: column indexes and their values, one after the other. Binary values are left out.
 * @internal
 */
export const readProperties = (bytes: Uint8Array, columns: Column[], properties: Record<string, unknown>, dropBinary: () => void): void => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  for (let at = 0; at < bytes.length;) {
    const column = columns[view.getUint16(at, true)]

    if (column === undefined) throw new RangeError('A property names a column the file does not have.')

    const { name, type, skipped } = column
    const sized = type >= STRING
    const size = sized ? view.getUint32(at + 2, true) : SIZES[type]!
    const start = at + (sized ? 6 : 2)

    at = start + size
    if (size === undefined || at > bytes.length || type > BINARY) throw new RangeError('A property runs past its feature.')

    if (skipped) continue

    if (type === BINARY) dropBinary()
    // oxlint-disable-next-line earthkit/no-object-dictionaries -- GeoJSON properties are a plain object
    else properties[name] = valueOf(view, bytes.subarray(start, at), { start, type })
  }
}
