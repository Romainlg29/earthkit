/** Reads columns back, one feature at a time. Worker-safe. */

import type { GeoJsonProperties } from 'geojson'

import { BOOLEAN, MISSING, NULL, NUMBER, PRESENT, STRING } from './columns.js'
import type { ShapeColumn } from './types.js'

/** Larger dictionaries (names, mostly unique) are decoded on each read, so reading a table does not copy it into strings. */
const MAXIMUM_CACHED_TEXTS = 4096

// A leading U+FEFF is part of the value, not a byte order mark
const decoder = new TextDecoder('utf-8', { ignoreBOM: true })

/** Up to this many sparse columns, searching each costs less than building the per-feature index. */
const MAXIMUM_SEARCHED_COLUMNS = 8

/** The slot of a feature in an ascending row list, or -1. */
const findRow = (rows: Uint32Array, row: number): number => {
  let low = 0
  let high = rows.length - 1

  while (low <= high) {
    const middle = (low + high) >>> 1
    const found = rows[middle]!

    if (found === row) return middle

    if (found < row) low = middle + 1
    else high = middle - 1
  }

  return -1
}

/** Reads one column's values. */
export class ColumnReader {
  readonly column: ShapeColumn
  protected readonly texts: string[] | null

  constructor(column: ShapeColumn) {
    this.column = column
    this.texts = column.kind === 'dictionary' && column.entryEnds.length <= MAXIMUM_CACHED_TEXTS ? [] : null
  }

  /** The feature's value: `undefined` when it has none. */
  read(index: number): unknown {
    const rows = this.column.rows
    const slot = rows === null ? index : findRow(rows, index)

    return slot < 0 ? undefined : this.valueAt(slot)
  }

  valueAt(slot: number): unknown {
    const column = this.column

    if (column.kind === 'number') {
      const presence = column.presence === null ? PRESENT : column.presence[slot]

      if (presence === MISSING) return undefined

      return presence === NULL ? null : column.values[slot]
    }

    const code = column.codes[slot]!

    if (code === MISSING) return undefined

    return code === NULL ? null : this.entry(code - PRESENT)
  }

  protected text(at: number): string {
    let text = this.texts?.[at]

    if (text === undefined) {
      const column = this.column as Extract<ShapeColumn, { kind: 'dictionary' }>

      text = decoder.decode(column.bytes.subarray(at === 0 ? 0 : column.entryEnds[at - 1], column.entryEnds[at]))

      if (this.texts !== null) this.texts[at] = text
    }

    return text
  }

  protected entry(at: number): unknown {
    const kind = (this.column as Extract<ShapeColumn, { kind: 'dictionary' }>).entryKinds[at]
    const text = this.text(at)

    if (kind === STRING) return text

    if (kind === NUMBER) return Number(text)

    // Parsed on each read, so a caller that changes the object changes no other feature's
    return kind === BOOLEAN ? text === 'true' : (JSON.parse(text) as unknown)
  }
}

/** The sparse columns' values, grouped by feature. */
interface SparseIndex {
  offsets: Uint32Array
  columns: Uint32Array
  slots: Uint32Array
}

const indexByRow = (readers: readonly ColumnReader[], count: number): SparseIndex => {
  const offsets = new Uint32Array(count + 1)

  for (const reader of readers) {
    for (const row of reader.column.rows!) offsets[row + 1]!++
  }

  for (let i = 0; i < count; i++) offsets[i + 1]! += offsets[i]!

  const next = offsets.slice(0, count)
  const columns = new Uint32Array(offsets[count]!)
  const slots = new Uint32Array(columns.length)

  for (let column = 0; column < readers.length; column++) {
    const rows = readers[column]!.column.rows!

    for (let slot = 0; slot < rows.length; slot++) {
      const at = next[rows[slot]!]!++

      columns[at] = column
      slots[at] = slot
    }
  }

  return { offsets, columns, slots }
}

/** Sets an own property, whatever its name. */
export const assignProperty = (properties: NonNullable<GeoJsonProperties>, name: string, value: unknown): void => {
  // Assigning "__proto__" would set the prototype instead
  if (name === '__proto__') Object.defineProperty(properties, name, { value, enumerable: true, writable: true, configurable: true })
  else properties[name] = value
}

/** Reads a table's properties, by name or all of a feature's at once. */
export class PropertyReader {
  protected readonly byName = new Map<string, ColumnReader>()
  protected readonly dense: ColumnReader[] = []
  protected readonly sparse: ColumnReader[] = []
  protected readonly count: number
  /** Made on the first read of all properties, so that read costs what the feature has, not the number of names. */
  protected index: SparseIndex | null = null

  constructor(columns: readonly ShapeColumn[], count: number) {
    this.count = count

    for (const column of columns) {
      const reader = new ColumnReader(column)

      this.byName.set(column.name, reader)

      if (column.rows === null) this.dense.push(reader)
      else this.sparse.push(reader)
    }
  }

  read(row: number, name: string): unknown {
    return this.byName.get(name)?.read(row)
  }

  readAll(row: number): NonNullable<GeoJsonProperties> {
    const properties: NonNullable<GeoJsonProperties> = {}

    for (const reader of this.dense) {
      const value = reader.valueAt(row)

      if (value !== undefined) assignProperty(properties, reader.column.name, value)
    }

    if (this.sparse.length > MAXIMUM_SEARCHED_COLUMNS) this.readIndexed(row, properties)
    else this.searchSparse(row, properties)

    return properties
  }

  protected searchSparse(row: number, properties: NonNullable<GeoJsonProperties>): void {
    for (const reader of this.sparse) {
      const value = reader.read(row)

      if (value !== undefined) assignProperty(properties, reader.column.name, value)
    }
  }

  protected readIndexed(row: number, properties: NonNullable<GeoJsonProperties>): void {
    const { offsets, columns, slots } = (this.index ??= indexByRow(this.sparse, this.count))

    for (let at = offsets[row]!; at < offsets[row + 1]!; at++) {
      const reader = this.sparse[columns[at]!]!

      assignProperty(properties, reader.column.name, reader.valueAt(slots[at]!))
    }
  }
}
