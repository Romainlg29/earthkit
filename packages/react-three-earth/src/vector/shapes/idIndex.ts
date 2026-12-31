/**
 * The row of each feature id in a table: a hash table in typed arrays, built once per table and thread, about eight
 * bytes a row. Worker-safe.
 */

import type { ShapeTable } from '../ShapeTable.js'
import type { GeoJsonFeatureId } from '../worker/geoJsonData.js'
import { ColumnReader } from './readers.js'
import { shapeTableData, type ShapeArrays } from './types.js'

const FNV_OFFSET = 0x811c9dc5
const FNV_PRIME = 0x01000193

const numberParts = new Float64Array(1)
const numberWords = new Int32Array(numberParts.buffer)

const hashOf = (id: GeoJsonFeatureId): number => {
  if (typeof id === 'number') {
    // Adding zero folds -0 into 0, which are one id
    numberParts[0] = id + 0

    return Math.imul(numberWords[0]! ^ Math.imul(numberWords[1]!, FNV_PRIME), 0x9e3779b1) >>> 0
  }

  let hash = FNV_OFFSET

  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), FNV_PRIME)

  return hash >>> 0
}

export class IdIndex {
  /** Per slot, a row plus one; zero is free. */
  protected readonly slots: Uint32Array
  protected readonly read: (row: number) => unknown
  /** For ids several rows carry, the rows after the first. */
  protected readonly repeats = new Map<number, number[]>()

  /** Throws `missing()` when a row has no string or number id. */
  constructor(rows: number, read: (row: number) => unknown, missing: () => Error) {
    this.read = read
    this.slots = new Uint32Array(2 ** Math.ceil(Math.log2(Math.max(rows * 2, 2))))

    for (let row = 0; row < rows; row++) {
      const id = read(row)

      if (typeof id !== 'string' && typeof id !== 'number') throw missing()

      this.add(row, id)
    }
  }

  protected add(row: number, id: GeoJsonFeatureId): void {
    const slot = this.slotOf(id)
    const first = this.slots[slot]! - 1

    if (first < 0) {
      this.slots[slot] = row + 1

      return
    }

    const repeats = this.repeats.get(first)

    if (repeats === undefined) this.repeats.set(first, [row])
    else repeats.push(row)
  }

  /** The slot holding this id, or the free one where it goes. */
  protected slotOf(id: GeoJsonFeatureId): number {
    const mask = this.slots.length - 1
    let slot = hashOf(id) & mask

    while (this.slots[slot] !== 0 && this.read(this.slots[slot]! - 1) !== id) slot = (slot + 1) & mask

    return slot
  }

  /** The first row of this id, or -1; also for what no row can carry (`remove: [undefined]`). */
  first(id: GeoJsonFeatureId): number {
    if (typeof id !== 'string' && typeof id !== 'number') return -1

    return this.slots[this.slotOf(id)]! - 1
  }

  /** The rows after the first that carry its id. */
  repeatsOf(first: number): readonly number[] | undefined {
    return this.repeats.get(first)
  }

  /** Whether a row carries an earlier row's id. */
  isRepeat(row: number): boolean {
    return this.repeats.size > 0 && this.first(this.read(row) as GeoJsonFeatureId) !== row
  }
}

const indexes = new WeakMap<ShapeArrays, Map<string | undefined, IdIndex>>()

/** The table's index by `id`, or by the `promoteId` property: made on first use and shared. */
export const idIndexOf = (table: ShapeTable, promoteId: string | undefined, missing: () => Error): IdIndex => {
  const arrays = shapeTableData(table.toTransferable())
  let byName = indexes.get(arrays)

  if (byName === undefined) indexes.set(arrays, (byName = new Map<string | undefined, IdIndex>()))

  let index = byName.get(promoteId)

  if (index === undefined) {
    const ids = arrays.ids === null ? null : new ColumnReader(arrays.ids)
    const read = promoteId === undefined ? (row: number) => ids?.read(row) : (row: number) => table.getProperty(row, promoteId)

    index = new IdIndex(table.length, read, missing)
    byName.set(promoteId, index)
  }

  return index
}
