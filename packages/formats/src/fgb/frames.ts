/** Larger than any real header or feature; a claim beyond it means a damaged file. */
const LARGEST_FRAME_BYTES = 256 * 1024 * 1024

/**
 * Takes a stream of pieces and gives back runs of the lengths asked for.
 * @internal
 */
export class Frames {
  protected buffer = new Uint8Array(64 * 1024)
  protected start = 0
  protected end = 0
  /** Bytes still to pass over without keeping them. */
  protected skipping = 0

  push(chunk: Uint8Array): void {
    const skipped = Math.min(this.skipping, chunk.length)
    const rest = chunk.subarray(skipped)

    this.skipping -= skipped
    if (this.end + rest.length > this.buffer.length) this.makeRoom(rest.length)

    this.buffer.set(rest, this.end)
    this.end += rest.length
  }

  get length(): number {
    return this.end - this.start
  }

  skip(bytes: number): void {
    const held = Math.min(bytes, this.length)

    this.start += held
    this.skipping += bytes - held
  }

  /** The next `bytes`, valid until the next `push`, or undefined when they have not all arrived. */
  take(bytes: number): Uint8Array | undefined {
    if (bytes > LARGEST_FRAME_BYTES) throw new RangeError('A record claims an impossible size.')

    if (this.length < bytes) return undefined

    const taken = this.buffer.subarray(this.start, this.start + bytes)

    this.start += bytes

    return taken
  }

  /** The next size-prefixed buffer. */
  takePrefixed(): Uint8Array | undefined {
    if (this.length < 4) return undefined

    const [first, second, third, fourth] = this.buffer.subarray(this.start, this.start + 4)
    const size = (first! | (second! << 8) | (third! << 16) | (fourth! << 24)) >>> 0

    if (size > LARGEST_FRAME_BYTES) throw new RangeError('A record claims an impossible size.')

    if (this.length < 4 + size) return undefined

    this.start += 4

    return this.take(size)
  }

  protected makeRoom(more: number): void {
    const held = this.length
    const target = held + more > this.buffer.length ? new Uint8Array(Math.max(held + more, this.buffer.length * 2)) : this.buffer

    target.set(this.buffer.subarray(this.start, this.end))
    this.buffer = target
    this.start = 0
    this.end = held
  }
}
