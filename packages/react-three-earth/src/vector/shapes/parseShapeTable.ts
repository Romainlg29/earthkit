/** A `ShapeTable` from a GeoJSON file's contents: what the shape table worker runs, and the main thread without one. */

import type { GeoJSON } from 'geojson'

import { ShapeTable } from '../ShapeTable.js'
import type { ShapePrecision } from './types.js'

/**
 * GeoJSON text to build a `ShapeTable` from: UTF-8 bytes, a `Blob` holding them, or a string.
 *
 * @example
 * ```ts
 * import type { ShapeTableSource } from '@earthkit/globe/vector'
 *
 * const source: ShapeTableSource = '{"type":"FeatureCollection","features":[]}'
 * ```
 */
export type ShapeTableSource = Blob | ArrayBuffer | Uint8Array | string

/** @internal */
export const isShapeTableSource = (source: unknown): source is ShapeTableSource =>
  typeof source === 'string' || source instanceof Blob || source instanceof ArrayBuffer || source instanceof Uint8Array

/** @internal */
export const isShared = (bytes: Uint8Array): boolean => typeof SharedArrayBuffer !== 'undefined' && bytes.buffer instanceof SharedArrayBuffer

/** V8's longest string: past it Node throws and Chromium's decoders give an empty one. */
const LONGEST_TEXT = 0x1f_ff_ff_e8

const decode = (source: ShapeTableSource): Promise<string> => {
  if (source instanceof Blob) return source.text()

  // A decoder and `Blob.text` drop the byte order mark; a string can still carry it
  if (typeof source === 'string') return Promise.resolve(source.codePointAt(0) === 0xfeff ? source.slice(1) : source)

  // A browser's decoder refuses shared memory
  const bytes = source instanceof Uint8Array && isShared(source) ? new Uint8Array(source) : source

  return Promise.resolve(new TextDecoder().decode(bytes))
}

const textOf = async (source: ShapeTableSource): Promise<string> => {
  let size = 0

  if (source instanceof Blob) size = source.size
  else if (typeof source !== 'string') size = source.byteLength

  const tooLong = (cause?: unknown): Error =>
    new Error(`buildShapeTable: ${size} bytes of text do not fit one string (about 512 MB); split the file or use vector tiles.`, { cause })
  let text: string

  try {
    text = await decode(source)
  } catch (error) {
    throw size >= LONGEST_TEXT ? tooLong(error) : error
  }

  if (text === '' && size >= LONGEST_TEXT) throw tooLong()

  return text
}

const parse = (text: string): GeoJSON => {
  try {
    return JSON.parse(text) as GeoJSON
  } catch (error) {
    throw new Error(`buildShapeTable: the data is not JSON (${(error as Error).message}); pass the text of a GeoJSON file.`, { cause: error })
  }
}

/**
 * Decodes, parses and builds; an abort between the first step and the rest stops it.
 * @internal
 */
export const parseShapeTable = async (source: ShapeTableSource, precision: ShapePrecision | undefined, signal?: AbortSignal): Promise<ShapeTable> => {
  const text = await textOf(source)

  signal?.throwIfAborted()

  return ShapeTable.fromGeoJson(parse(text), precision === undefined ? {} : { precision })
}
