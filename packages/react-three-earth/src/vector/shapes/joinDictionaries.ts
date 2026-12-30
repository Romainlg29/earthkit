/**
 * Folds a large text column by copying the bytes of the values still used and renumbering the codes, instead of
 * decoding and encoding each row's. Values no row holds are left behind, and equal ones stay one. Worker-safe.
 */

import { codeArrayFor, NULL, PRESENT } from './columns.js'
import type { ShapeColumn } from './types.js'

export type DictionaryColumn = Extract<ShapeColumn, { kind: 'dictionary' }>

const FNV_PRIME = 0x01000193

const startOf = (column: DictionaryColumn, entry: number): number => (entry === 0 ? 0 : column.entryEnds[entry - 1]!)

const hashOf = (column: DictionaryColumn, entry: number): number => {
  let hash = column.entryKinds[entry]!

  for (let at = startOf(column, entry); at < column.entryEnds[entry]!; at++) hash = Math.imul(hash ^ column.bytes[at]!, FNV_PRIME)

  return hash
}

const isSameEntry = (first: DictionaryColumn, entry: number, second: DictionaryColumn, other: number): boolean => {
  const start = startOf(first, entry)
  const length = first.entryEnds[entry]! - start
  const otherStart = startOf(second, other)

  if (first.entryKinds[entry] !== second.entryKinds[other] || second.entryEnds[other]! - otherStart !== length) return false

  for (let at = 0; at < length; at++) if (first.bytes[start + at] !== second.bytes[otherStart + at]) return false

  return true
}

/** Per entry of both columns (the base's first), the one that stands for its value. */
const sharedEntries = (base: DictionaryColumn, changed: DictionaryColumn): Uint32Array => {
  const baseCount = base.entryEnds.length
  const shared = new Uint32Array(baseCount + changed.entryEnds.length)
  const byHash = new Map<number, number[]>()

  for (let i = 0; i < shared.length; i++) shared[i] = i

  for (let entry = 0; entry < changed.entryEnds.length; entry++) {
    const hash = hashOf(changed, entry)
    const found = byHash.get(hash)

    if (found === undefined) byHash.set(hash, [entry])
    else found.push(entry)
  }

  for (let entry = 0; entry < baseCount; entry++) {
    for (const other of byHash.get(hashOf(base, entry)) ?? []) if (isSameEntry(base, entry, changed, other)) shared[baseCount + other] = entry
  }

  return shared
}

/** The entries of the new column, filled as rows first use them. */
class UsedEntries {
  protected readonly base: DictionaryColumn
  protected readonly changed: DictionaryColumn | undefined
  /** Per entry of both columns, its new code; zero until a row uses it. */
  protected readonly codes: Uint32Array
  protected readonly shared: Uint32Array | null
  protected readonly kinds: Uint8Array
  protected readonly ends: Uint32Array
  protected readonly bytes: Uint8Array
  protected count = 0
  protected end = 0

  constructor(base: DictionaryColumn, changed: DictionaryColumn | undefined) {
    const entries = base.entryEnds.length + (changed?.entryEnds.length ?? 0)

    this.base = base
    this.changed = changed
    this.codes = new Uint32Array(entries)
    this.shared = changed === undefined ? null : sharedEntries(base, changed)
    this.kinds = new Uint8Array(entries)
    this.ends = new Uint32Array(entries)
    this.bytes = new Uint8Array(base.bytes.length + (changed?.bytes.length ?? 0))
  }

  /** The new code of an entry of both columns, numbered as the base's then the changes'. */
  codeOf(entry: number): number {
    const standing = this.shared === null ? entry : this.shared[entry]!

    let code = this.codes[standing]!

    if (code === 0) this.codes[standing] = code = this.add(standing)

    return code
  }

  protected add(entry: number): number {
    const baseCount = this.base.entryEnds.length
    const column = entry < baseCount ? this.base : this.changed!
    const at = entry < baseCount ? entry : entry - baseCount

    for (let byte = startOf(column, at); byte < column.entryEnds[at]!; byte++) this.bytes[this.end++] = column.bytes[byte]!

    this.kinds[this.count] = column.entryKinds[at]!
    this.ends[this.count] = this.end

    return PRESENT + this.count++
  }

  column(name: string, codes: Uint32Array): DictionaryColumn {
    const Codes = codeArrayFor(PRESENT + this.count - 1)
    const entryKinds = this.kinds.slice(0, this.count)
    const entryEnds = this.ends.slice(0, this.count)

    return { kind: 'dictionary', name, rows: null, codes: new Codes(codes), entryKinds, entryEnds, bytes: this.bytes.slice(0, this.end) }
  }
}

/**
 * One column of the rows picked from two dense ones; a pick is a base row, or a changed one as `~row`. Null when no
 * picked row has a value.
 */
export const joinDictionaries = (rows: Int32Array, base: DictionaryColumn, changed: DictionaryColumn | undefined): DictionaryColumn | null => {
  const used = new UsedEntries(base, changed)
  const codes = new Uint32Array(rows.length)
  let isEmpty = true

  for (let i = 0; i < rows.length; i++) {
    const pick = rows[i]!
    let code = 0

    if (pick >= 0) code = base.codes[pick]!
    else if (changed !== undefined) code = changed.codes[~pick]!

    if (code === 0) continue

    isEmpty = false
    codes[i] = code === NULL ? NULL : used.codeOf(code - PRESENT + (pick < 0 ? base.entryEnds.length : 0))
  }

  return isEmpty ? null : used.column(base.name, codes)
}
