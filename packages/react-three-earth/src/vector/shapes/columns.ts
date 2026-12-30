/**
 * Property and id columns: a first pass over the features measures each column, a second writes straight into its typed
 * arrays. Worker-safe.
 */

import type { ShapeColumn } from './types.js'

export const MISSING = 0
export const NULL = 1
export const PRESENT = 2

export const STRING = 0
export const NUMBER = 1
export const BOOLEAN = 2
const JSON_TEXT = 3

/** A UTF-16 surrogate with no partner, which UTF-8 cannot hold. */
const LONE_SURROGATE = /\p{Surrogate}/u

const encoder = new TextEncoder()

/** JSON's form of a value, or undefined when it has none (a BigInt, a cycle, a `toJSON` returning undefined). */
const toJson = (value: unknown): string | undefined => {
  try {
    return JSON.stringify(value)
  } catch {
    return undefined
  }
}

/** The distinct values of a column; one lookup per kind, so `1`, `"1"`, `true` and `"true"` never merge. */
class Dictionary {
  readonly kinds: number[] = []
  readonly texts: string[] = []
  protected readonly lookups: Array<Map<string, number> | undefined> = [undefined, undefined, undefined, undefined]

  /** The code of a value that is neither missing nor null; undefined when JSON cannot hold it. */
  codeOf(value: unknown): number | undefined {
    if (typeof value === 'string' && !LONE_SURROGATE.test(value)) return this.add(STRING, value)

    // String(-0) is "0"
    if (typeof value === 'number') return this.add(NUMBER, Object.is(value, -0) ? '-0' : String(value))

    if (typeof value === 'boolean') return this.add(BOOLEAN, String(value))

    // JSON escapes lone surrogates, so such a string survives as JSON
    const json = toJson(value)

    return json === undefined ? undefined : this.add(JSON_TEXT, json)
  }

  protected add(kind: number, text: string): number {
    const lookup = (this.lookups[kind] ??= new Map<string, number>())
    let code = lookup.get(text)

    if (code === undefined) {
      code = this.texts.length + PRESENT
      lookup.set(text, code)
      this.kinds.push(kind)
      this.texts.push(text)
    }

    return code
  }
}

const encodeTexts = (texts: readonly string[]): { bytes: Uint8Array; entryEnds: Uint32Array } => {
  let longest = 0

  // UTF-8 takes at most three bytes per UTF-16 unit
  for (const text of texts) longest += text.length * 3

  const scratch = new Uint8Array(longest)
  const entryEnds = new Uint32Array(texts.length)
  let end = 0

  for (let i = 0; i < texts.length; i++) {
    end += encoder.encodeInto(texts[i]!, scratch.subarray(end)).written
    entryEnds[i] = end
  }

  return { bytes: scratch.slice(0, end), entryEnds }
}

/** The smallest array that holds codes up to `largest`. */
export const codeArrayFor = (largest: number): Uint8ArrayConstructor | Uint16ArrayConstructor | Uint32ArrayConstructor => {
  if (largest <= 0xff) return Uint8Array

  return largest <= 0xffff ? Uint16Array : Uint32Array
}

/** The smallest signed array that holds whole numbers from `smallest` to `largest`. */
const integerArrayFor = (smallest: number, largest: number): Int8ArrayConstructor | Int16ArrayConstructor | Int32ArrayConstructor => {
  if (smallest >= -0x80 && largest <= 0x7f) return Int8Array

  return smallest >= -0x8000 && largest <= 0x7fff ? Int16Array : Int32Array
}

/** One column: `measure` sees every value first, then `write` sees them again in the same order. */
export class ColumnWriter {
  readonly name: string
  /** How many features have a value. */
  protected size = 0
  protected isNumeric = true
  protected isInt32 = true
  /** False for a column of nulls alone, which takes less as dictionary codes. */
  protected hasNumber = false
  /** The range of the numbers, which sets their width while all are whole. */
  protected smallest = 0
  protected largest = 0
  protected hasNull = false
  protected written = 0
  /** The feature of each value; null when every feature has one. */
  protected rows: Uint32Array | null = null
  protected presence: Uint8Array | null = null
  protected numbers: Int8Array | Int16Array | Int32Array | Float64Array | null = null
  protected codes: Uint32Array | null = null
  protected readonly dictionary = new Dictionary()

  constructor(name: string) {
    this.name = name
  }

  measure(value: unknown): void {
    this.size++

    if (value === null) this.hasNull = true
    else if (typeof value === 'number') this.measureNumber(value)
    else this.isNumeric = false
  }

  protected measureNumber(value: number): void {
    this.hasNumber = true
    // False for fractions, NaN, -0 and anything past 32 bits
    this.isInt32 &&= Object.is(value | 0, value)

    if (value < this.smallest) this.smallest = value

    if (value > this.largest) this.largest = value
  }

  /** Makes the arrays, once every value of `count` features has been measured. */
  allocate(count: number): void {
    if (!this.isNumeric || !this.hasNumber) {
      this.codes = new Uint32Array(this.size)
      if (this.size < count) this.rows = new Uint32Array(this.size)

      return
    }

    const Values = this.isInt32 ? integerArrayFor(this.smallest, this.largest) : Float64Array
    const width = Values.BYTES_PER_ELEMENT
    const isPartial = this.size < count || this.hasNull
    const isSparse = this.size * (4 + width + (this.hasNull ? 1 : 0)) < count * (width + (isPartial ? 1 : 0))
    const length = isSparse ? this.size : count

    if (isSparse) this.rows = new Uint32Array(length)

    if (this.hasNull || (!isSparse && isPartial)) this.presence = new Uint8Array(length)

    this.numbers = new Values(length)
  }

  /** False when JSON cannot hold the value. */
  write(row: number, value: unknown): boolean {
    const at = this.written++

    if (this.rows !== null) this.rows[at] = row

    if (this.codes !== null) {
      const code = value === null ? NULL : this.dictionary.codeOf(value)

      if (code === undefined) return false

      this.codes[at] = code

      return true
    }

    const slot = this.rows === null ? row : at

    if (value !== null) this.numbers![slot] = value as number

    if (this.presence !== null) this.presence[slot] = value === null ? NULL : PRESENT

    return true
  }

  finish(count: number): ShapeColumn {
    const { name, rows, presence, numbers } = this

    return numbers === null ? this.finishDictionary(count) : { kind: 'number', name, rows, presence, values: numbers }
  }

  /** Narrows the codes, and spreads them over every feature when that is smaller than listing the rows. */
  protected finishDictionary(count: number): ShapeColumn {
    const found = this.codes!
    const { texts, kinds } = this.dictionary
    const Codes = codeArrayFor(texts.length + PRESENT - 1)
    const width = Codes.BYTES_PER_ELEMENT
    const rows = this.rows !== null && this.size * (4 + width) < count * width ? this.rows : null
    const codes = new Codes(rows === null ? count : this.size)

    if (rows === null && this.rows !== null) {
      for (let i = 0; i < found.length; i++) codes[this.rows[i]!] = found[i]!
    } else {
      codes.set(found)
    }

    return { kind: 'dictionary', name: this.name, rows, codes, entryKinds: Uint8Array.from(kinds), ...encodeTexts(texts) }
  }
}
