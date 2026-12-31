const decoder = new TextDecoder()

/**
 * A FlatBuffers table, read in place. Only what FlatGeobuf's header and features use.
 * @internal
 */
export class FlatTable {
  constructor(
    readonly view: DataView,
    readonly position: number,
  ) {}

  static root(bytes: Uint8Array): FlatTable {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

    return new FlatTable(view, view.getUint32(0, true))
  }

  /** Where a field is, or 0 when the table leaves it at its default. */
  field(id: number): number {
    const table = this.position - this.view.getInt32(this.position, true)
    const slot = 4 + 2 * id

    if (slot >= this.view.getUint16(table, true)) return 0

    const offset = this.view.getUint16(table + slot, true)

    return offset === 0 ? 0 : this.position + offset
  }

  uint8(id: number, fallback = 0): number {
    const at = this.field(id)

    return at === 0 ? fallback : this.view.getUint8(at)
  }

  uint16(id: number, fallback: number): number {
    const at = this.field(id)

    return at === 0 ? fallback : this.view.getUint16(at, true)
  }

  int32(id: number): number {
    const at = this.field(id)

    return at === 0 ? 0 : this.view.getInt32(at, true)
  }

  uint64(id: number): number {
    const at = this.field(id)

    return at === 0 ? 0 : Number(this.view.getBigUint64(at, true))
  }

  /** The length of a vector of `bytes`-sized elements and where they start, 0 long when absent. */
  vector(id: number, bytes: number): { length: number; start: number } {
    const at = this.field(id)

    if (at === 0) return { length: 0, start: 0 }

    const vector = at + this.view.getUint32(at, true)
    const length = this.view.getUint32(vector, true)
    const start = vector + 4

    // Checked before anything is allocated for it
    if (length * bytes > this.view.byteLength - start) throw new RangeError('A vector runs past its buffer.')

    return { length, start }
  }

  bytes(id: number): Uint8Array {
    const { length, start } = this.vector(id, 1)

    return new Uint8Array(this.view.buffer, this.view.byteOffset + start, length)
  }

  string(id: number): string {
    return decoder.decode(this.bytes(id))
  }

  table(id: number): FlatTable | undefined {
    const at = this.field(id)

    return at === 0 ? undefined : new FlatTable(this.view, at + this.view.getUint32(at, true))
  }

  tables(id: number): FlatTable[] {
    const { length, start } = this.vector(id, 4)

    return Array.from({ length }, (_value, index) => {
      const at = start + 4 * index

      return new FlatTable(this.view, at + this.view.getUint32(at, true))
    })
  }
}
