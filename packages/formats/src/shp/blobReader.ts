/** Read at once, so that records in a row do not each ask the Blob. */
const WINDOW_BYTES = 256 * 1024
/** Read when going back, as an edited file's index does: a large window would be read over and over. */
const BACKWARD_BYTES = 4096

/** Reads slices of a Blob through a window.
 * @internal */
export class BlobReader {
  protected window = new Uint8Array(0)
  protected windowStart = 0

  constructor(protected readonly blob: Blob) {}

  get size(): number {
    return this.blob.size
  }

  /** `length` bytes from `offset`, valid until the next read. */
  async read(offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
    if (offset < 0 || length < 0 || offset + length > this.blob.size) throw new RangeError('a record ends past the end of the file.')

    if (offset < this.windowStart || offset + length > this.windowStart + this.window.length) {
      const end = offset + Math.max(length, offset < this.windowStart ? BACKWARD_BYTES : WINDOW_BYTES)

      this.window = new Uint8Array(await this.blob.slice(offset, end).arrayBuffer())
      this.windowStart = offset
    }

    return this.window.subarray(offset - this.windowStart, offset - this.windowStart + length)
  }
}
