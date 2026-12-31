import type { ShapePrecision, ShapeTable } from '@earthkit/globe/vector'

import { readFeatureTable } from './features/featureTable.js'
import { parseFlatGeobuf } from './fgb/parseFlatGeobuf.js'
import type { ReadFlatGeobufOptions } from './flatgeobuf.js'

/** Which columns to keep, how to build the table, and how to run or stop the read. */
export interface ReadFlatGeobufTableOptions extends ReadFlatGeobufOptions {
  /**
   * `'centimeter'` (the default) keeps positions within 1 cm in half the memory of `'full'`, which keeps every digit.
   * Heights above about 16 km and longitudes past ±214.7° need `'full'`.
   */
  precision?: ShapePrecision
}

/** One file as compact arrays. */
export interface FlatGeobufTableResult {
  /** Pass it to a `GeoJsonSource` as `data`. */
  data: ShapeTable
  /** Empty because a FlatGeobuf file holds one layer. */
  layers: string[]
  /** One message per kind of problem, with its count. */
  warnings: string[]
}

const createFlatGeobufTableWorker = (): Worker =>
  new Worker(new URL('./flatGeobufTableWorker.ts', import.meta.url), { type: 'module', name: 'earthkit flatgeobuf table' })

/**
 * Read a FlatGeobuf file as a `ShapeTable`, the map's binary format. A worker reads and builds, and its arrays move to
 * the page without a copy. It needs `@earthkit/globe`.
 *
 * @example
 * ```ts
 * import { readFlatGeobufTable } from '@earthkit/formats/flatgeobuf-table'
 * import { GeoJsonSource } from '@earthkit/globe/vector'
 *
 * declare const file: File
 * const { data } = await readFlatGeobufTable(file)
 * const source = new GeoJsonSource({ id: 'parcels', data })
 * ```
 */
export const readFlatGeobufTable = (
  file: Blob,
  { createWorker = createFlatGeobufTableWorker, precision = 'centimeter', signal, columns, idColumn }: ReadFlatGeobufTableOptions = {},
): Promise<FlatGeobufTableResult> =>
  readFeatureTable({ parse: parseFlatGeobuf, request: { file, options: { columns, idColumn }, precision }, createWorker, label: 'FlatGeobuf', signal })
