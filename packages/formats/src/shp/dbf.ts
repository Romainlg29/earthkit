import type { FeatureSink } from '../features/sink.js'
import type { BlobReader } from './blobReader.js'
import { textDecoderOf, type DecodeText } from './encoding.js'

const DELETED = 0x2a
const FIELDS_END = 0x0d
const DESCRIPTOR_BYTES = 32

interface Field {
  name: string
  type: string
  /** From the start of a record. */
  start: number
  length: number
}

/** The table of attributes, one record per shape.
 * @internal */
export interface Dbf {
  records: number
  recordBytes: number
  headerBytes: number
  fields: Field[]
  decode: DecodeText
}

/** @internal */
export interface DbfText {
  encoding: string | undefined
  cpg: string | undefined
}

/** @internal */
export const readDbfHeader = async (reader: BlobReader, { encoding, cpg }: DbfText, sink: FeatureSink): Promise<Dbf> => {
  const start = await reader.read(0, DESCRIPTOR_BYTES)
  const view = new DataView(start.buffer, start.byteOffset, start.byteLength)
  const records = view.getUint32(4, true)
  const headerBytes = view.getUint16(8, true)
  const recordBytes = view.getUint16(10, true)
  const decode = textDecoderOf(encoding, cpg, view.getUint8(29), label =>
    sink.warn('encoding', () => `The attributes are in ${label}, which cannot be read; pass \`encoding\` if their text looks wrong.`),
  )
  const header = await reader.read(0, headerBytes)
  const descriptors: number[] = []

  for (let at = DESCRIPTOR_BYTES; at + DESCRIPTOR_BYTES <= header.length && header[at] !== FIELDS_END; at += DESCRIPTOR_BYTES) descriptors.push(at)

  // Long character fields keep the high byte of their length in the decimals, unless other writers left decimals there
  const long = 1 + descriptors.reduce((total, at) => total + header[at + 16]!, 0) !== recordBytes
  const fields: Field[] = []
  let position = 1

  for (const at of descriptors) {
    const nameEnd = header.indexOf(0, at)
    const name = decode(header.subarray(at, nameEnd === -1 || nameEnd > at + 11 ? at + 11 : nameEnd)).trim()
    const type = String.fromCharCode(header[at + 11]!)
    const length = long && type === 'C' ? header[at + 16]! + 256 * header[at + 17]! : header[at + 16]!

    // Assigning `__proto__` would set the prototype instead of a property. A field of no bytes holds nothing
    if (length > 0) fields.push({ name: name === '__proto__' ? '_proto_' : name, type, start: position, length })

    position += length
  }

  if (position > recordBytes) throw new RangeError('the .dbf fields are longer than its records.')

  return { records, headerBytes, recordBytes, fields, decode }
}

const numberOf = (text: string): number | string | null => {
  // `Number` would also read `0x10` and blanks
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null

  const value = Number(text)

  if (!Number.isFinite(value)) return null

  // An id of 19 digits stays text rather than losing its last ones
  return /^[+-]?\d+$/.test(text) && !Number.isSafeInteger(value) ? text : value
}

const binaryOf = (type: string, bytes: Uint8Array): number | null | undefined => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (type === 'I' && bytes.length === 4) return view.getInt32(0, true)

  if ((type === 'B' || type === 'O') && bytes.length === 8) return view.getFloat64(0, true)

  if (type === 'Y' && bytes.length === 8) return Number(view.getBigInt64(0, true)) / 10_000

  return undefined
}

/** Julian day of 1 January 1970. */
const EPOCH_DAY = 2_440_588

const timeOf = (bytes: Uint8Array): string | null => {
  if (bytes.length !== 8) return null

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const day = view.getInt32(0, true)
  const date = new Date((day - EPOCH_DAY) * 86_400_000 + view.getInt32(4, true))

  return day === 0 || Number.isNaN(date.getTime()) ? null : date.toISOString()
}

const textValueOf = (type: string, text: string): unknown => {
  if (type === 'N' || type === 'F') return numberOf(text.trim())

  if (type === 'L') {
    if (/^[YyTt]$/.test(text)) return true

    return /^[NnFf]$/.test(text) ? false : null
  }

  if (type === 'D') return /^\d{8}$/.test(text) && text !== '00000000' ? `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}` : null

  // Character fields are padded with spaces
  const trimmed = text.replace(/ +$/, '')

  return trimmed === '' ? null : trimmed
}

/** A field's value, or undefined for a kind that is left out. */
const valueOf = (type: string, bytes: Uint8Array, decode: DecodeText): unknown => {
  if (type === 'T') return timeOf(bytes)

  if (!'CNFLD'.includes(type)) return binaryOf(type, bytes)

  // Text ends at its first NUL
  const end = bytes.indexOf(0)

  return textValueOf(type, decode(end === -1 ? bytes : bytes.subarray(0, end)))
}

/** A record's values, or undefined when it is marked as deleted.
 * @internal */
export const readDbfRecord = (
  record: Uint8Array,
  { fields, decode }: Dbf,
  wanted: Set<string> | undefined,
  sink: FeatureSink,
): Record<string, unknown> | undefined => {
  if (record[0] === DELETED) return undefined

  const properties = new Map<string, unknown>()

  for (const { name, type, start, length } of fields) {
    if (wanted !== undefined && !wanted.has(name)) continue

    const value = valueOf(type, record.subarray(start, start + length), decode)

    if (value === undefined) sink.warn('memo', count => `${count} memo or binary ${count === 1 ? 'value is' : 'values are'} left out.`)
    else properties.set(name, value)
  }

  return Object.fromEntries(properties)
}
