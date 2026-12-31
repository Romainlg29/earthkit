import { LocatedError } from './errors.js'

/**
 * A member of a collection's `features` array.
 * @internal
 */
export const FEATURE = 0

/** A whole top-level object without a `features` array. */
const RECORD = 1

/**
 * A top-level object whose `features` array went ahead of it and is empty here.
 * @internal
 */
export const COLLECTION = 2

/** @internal */
export const ITEM_FIELDS = 3

/** Whole records as one JSON array in UTF-8 bytes, so another thread gets them without a copy.
 * @internal */
export interface RecordBatch {
  bytes: Uint8Array<ArrayBuffer>
  /** Per item: where its bytes end, the line it starts on and its kind. */
  items: Uint32Array<ArrayBuffer>
}

// About 1 ms of parsing on a desktop, so that a phone several times slower still fits a batch between two frames.
const BATCH_BYTES = 128 * 1024
const BYTE_ORDER_MARK = [0xef, 0xbb, 0xbf]
const RECORD_SEPARATOR = 30
const NEW_LINE = 10
const COMMA = 44
const OPEN_ARRAY = 91
const CLOSE_ARRAY = 93
const isSpace = (code: number): boolean => code === 32 || code === 9 || code === 13 || code === NEW_LINE

class ByteBuffer {
  bytes = new Uint8Array(1024)
  length = 0

  append(source: Uint8Array, start: number, end: number): void {
    const length = this.length + end - start

    // One spare byte, for the separator after it
    if (length >= this.bytes.length) this.grow(length + 1)

    this.bytes.set(source.subarray(start, end), this.length)
    this.length = length
  }

  protected grow(needed: number): void {
    const grown = new Uint8Array(Math.max(needed, this.bytes.length * 2))

    grown.set(this.bytes.subarray(0, this.length))
    this.bytes = grown
  }
}

/**
 * Cuts GeoJSON bytes into features and records without parsing or decoding them: every structural character of JSON is
 * one byte in UTF-8. The features of a collection leave as they pass, so a file never has to fit in memory.
 * @internal
 */
export class RecordSplitter {
  readonly batches: RecordBatch[] = []
  protected line = 1
  protected depth = 0
  protected quoted = false
  protected escaped = false
  protected markBytes = 0
  protected needsSeparator = false
  protected records = 0
  /** The bytes of `chunk` before this one are already kept. */
  protected first = 0
  protected readonly output = new ByteBuffer()
  protected items: number[] = []
  protected itemStart = 1
  protected itemLine = 1
  protected inFeatures = false
  protected isFirstItem = true
  protected hasFeatures = false
  /** The record without its features. */
  protected readonly envelope = new ByteBuffer()
  protected recordLine = 1
  /** Where the current member of the record starts in the envelope. */
  protected memberStart = 0

  constructor() {
    this.output.bytes[0] = OPEN_ARRAY
    this.output.length = 1
  }

  /** Reads the next bytes and adds the batches they complete to `batches`. */
  push(chunk: Uint8Array): void {
    let index = 0

    this.first = 0
    while (index < chunk.length) index = this.depth === 0 ? this.betweenRecords(chunk, index) : this.insideRecord(chunk, index)

    if (this.depth > 0) this.keep(chunk, chunk.length)
  }

  /** Adds the last batch and returns how many records there were. */
  finish(): number {
    if (this.depth !== 0) this.refuseUnclosed()

    this.flush()

    return this.records
  }

  protected betweenRecords(chunk: Uint8Array, start: number): number {
    for (let index = start; index < chunk.length; index++) {
      const code = chunk[index]!

      if (code === NEW_LINE) this.line++

      if (code === NEW_LINE || code === RECORD_SEPARATOR) this.needsSeparator = false
      else if (code === 123) {
        this.openRecord(index)

        return index + 1
      } else if (this.isByteOrderMark(code)) this.markBytes++
      else if (!isSpace(code)) this.refuse(code)
    }

    return chunk.length
  }

  protected isByteOrderMark(code: number): boolean {
    return this.records === 0 && this.line === 1 && code === BYTE_ORDER_MARK[this.markBytes]
  }

  protected refuse(code: number): never {
    if (code > 127) throw new LocatedError(this.line, 'Unexpected bytes between two records. Save the file as GeoJSON in UTF-8.')

    throw new LocatedError(this.line, 'Start each GeoJSON object on a new line or with a record separator.')
  }

  /** Names the feature that never ended: everything after it looked like a part of it. */
  protected refuseUnclosed(): never {
    if (!this.inFeatures) throw new LocatedError(this.recordLine, 'Incomplete GeoJSON. Close the record and its arrays.')

    this.skipBlanks()

    throw new LocatedError(this.itemLine, 'Incomplete GeoJSON. Close this feature, its strings and the features array.')
  }

  protected openRecord(index: number): void {
    if (this.needsSeparator) this.refuse(0)

    this.depth = 1
    this.recordLine = this.line
    this.hasFeatures = false
    this.first = index
    this.memberStart = 1
  }

  protected insideRecord(chunk: Uint8Array, start: number): number {
    let quoted = this.quoted
    let escaped = this.escaped
    let index = start

    for (; index < chunk.length && this.depth > 0; index++) {
      const code = chunk[index]!

      if (quoted) {
        if (escaped) escaped = false
        else if (code === 92) escaped = true
        else if (code === 34) quoted = false
      } else if (code === 34) quoted = true
      // Digits, capitals and most punctuation: the bulk of a file is coordinates
      else if (code <= COMMA || code >= OPEN_ARRAY) this.structure(chunk, index, code)
    }

    this.quoted = quoted
    this.escaped = escaped

    return index
  }

  protected structure(chunk: Uint8Array, index: number, code: number): void {
    if (code === COMMA) {
      if (this.depth === 1) this.memberStart = this.envelope.length + index + 1 - this.first
      else if (this.depth === 2 && this.inFeatures) this.endFeature(chunk, index, false)
    } else if (code === NEW_LINE) this.line++
    else if (code === 123 || code === OPEN_ARRAY) {
      if (this.depth === 1 && code === OPEN_ARRAY) this.openArray(chunk, index)

      this.depth++
    } else if (code === 125 || code === CLOSE_ARRAY) this.close(chunk, index, code)
  }

  protected close(chunk: Uint8Array, index: number, code: number): void {
    if (this.depth === 2 && this.inFeatures) {
      if (code !== CLOSE_ARRAY) {
        this.keep(chunk, index)
        this.refuseUnclosed()
      }

      this.endFeature(chunk, index, true)
    }

    this.depth--
    if (this.depth === 0) this.endRecord(chunk, index + 1)
  }

  /** Looks at a record's own array: only its `features` are taken apart, whatever the order of its members. */
  protected openArray(chunk: Uint8Array, index: number): void {
    this.keep(chunk, index)

    if (!this.isFeaturesKey()) return

    if (this.hasFeatures) throw new LocatedError(this.recordLine, 'Give the collection just one features array.')

    this.keep(chunk, index + 1)
    this.hasFeatures = true
    this.inFeatures = true
    this.isFirstItem = true
    this.itemLine = this.line
  }

  /** Whether the member that starts here is `"features":`, which JSON may also write with escapes. */
  protected isFeaturesKey(): boolean {
    const text = new TextDecoder().decode(this.envelope.bytes.subarray(this.memberStart, this.envelope.length)).trim()

    if (!text.endsWith(':')) return false

    try {
      return JSON.parse(text.slice(0, -1)) === 'features'
    } catch {
      // Not a key: parsing the record says what is wrong with it
      return false
    }
  }

  protected endFeature(chunk: Uint8Array, index: number, isLast: boolean): void {
    this.keep(chunk, index)

    const isBlank = this.skipBlanks()

    // `[]` has no features; `[{},]` keeps its blank one, which then fails to parse
    if (isBlank && isLast && this.isFirstItem) this.output.length = this.itemStart
    else this.endItem(this.itemLine, FEATURE)

    this.itemLine = this.line
    this.isFirstItem = false
    this.inFeatures = !isLast
    // The closing ] belongs to the envelope, a comma to nobody
    this.first = isLast ? index : index + 1
  }

  /** Moves `itemLine` to where the item's text starts, and says whether it has none. */
  protected skipBlanks(): boolean {
    const { bytes, length } = this.output
    let start = this.itemStart

    for (; start < length && isSpace(bytes[start]!); start++) {
      if (bytes[start] === NEW_LINE) this.itemLine++
    }

    return start === length
  }

  protected endRecord(chunk: Uint8Array, end: number): void {
    this.keep(chunk, end)
    this.output.append(this.envelope.bytes, 0, this.envelope.length)
    this.envelope.length = 0
    this.endItem(this.recordLine, this.hasFeatures ? COLLECTION : RECORD)
    this.needsSeparator = true
    this.records++
  }

  protected keep(chunk: Uint8Array, end: number): void {
    const target = this.inFeatures ? this.output : this.envelope

    if (end > this.first) target.append(chunk, this.first, end)

    this.first = end
  }

  protected endItem(line: number, kind: number): void {
    const { output } = this

    this.items.push(output.length, line, kind)
    // `append` leaves room for it
    output.bytes[output.length++] = COMMA
    this.itemStart = output.length
    if (output.length >= BATCH_BYTES) this.flush()
  }

  protected flush(): void {
    if (this.items.length === 0) return

    const { output } = this

    output.bytes[output.length - 1] = CLOSE_ARRAY
    this.batches.push({ bytes: output.bytes.slice(0, output.length), items: new Uint32Array(this.items) })
    this.items = []
    output.length = 1
    this.itemStart = 1
  }
}
