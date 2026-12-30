/** Moves every column into one buffer: thousands of small ones cost tens of milliseconds to transfer. Worker-safe. */

import type { ShapeColumn } from './types.js'

type Column = Uint8Array | Uint16Array | Uint32Array | Int8Array | Int16Array | Int32Array | Float64Array

/** Every view starts on a multiple of this, which suits each element type. */
const ALIGNMENT = 8

const aligned = (bytes: number): number => Math.ceil(bytes / ALIGNMENT) * ALIGNMENT

class Arena {
  protected readonly buffer: ArrayBuffer
  protected used = 0

  constructor(byteLength: number) {
    this.buffer = new ArrayBuffer(byteLength)
  }

  /** A copy of the view inside the arena. */
  move<View extends Column>(view: View): View {
    const Type = view.constructor as new (buffer: ArrayBuffer, byteOffset: number, length: number) => View
    const moved = new Type(this.buffer, this.used, view.length)

    moved.set(view)
    this.used += aligned(view.byteLength)

    return moved
  }
}

const sizeOf = (column: ShapeColumn): number => {
  let size = 0

  for (const value of Object.values(column)) {
    if (ArrayBuffer.isView(value)) size += aligned(value.byteLength)
  }

  return size
}

const moveColumn = (arena: Arena, column: ShapeColumn): ShapeColumn => {
  const rows = column.rows === null ? null : arena.move(column.rows)

  if (column.kind === 'number') {
    const presence = column.presence === null ? null : arena.move(column.presence)

    return { kind: column.kind, name: column.name, rows, presence, values: arena.move(column.values) }
  }

  const { kind, name, codes, entryKinds, entryEnds, bytes } = column

  return {
    kind,
    name,
    rows,
    codes: arena.move(codes),
    entryKinds: arena.move(entryKinds),
    entryEnds: arena.move(entryEnds),
    bytes: arena.move(bytes),
  }
}

/** The same columns, as views of one shared buffer. */
export const packColumns = (columns: readonly ShapeColumn[]): ShapeColumn[] => {
  const arena = new Arena(columns.reduce((total, column) => total + sizeOf(column), 0))

  return columns.map(column => moveColumn(arena, column))
}
