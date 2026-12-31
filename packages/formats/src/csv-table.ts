import type { ShapePrecision, ShapeTable } from '@earthkit/globe/vector'

import type { ReadCsvOptions } from './csv.js'
import { parseCsv } from './csv/parseCsv.js'
import { readFeatureTable } from './features/featureTable.js'

/** Which columns hold what, how to build the table, and how to run or stop the read. */
export interface ReadCsvTableOptions extends ReadCsvOptions {
  /**
   * `'centimeter'` (the default) keeps positions within 1 cm in half the memory of `'full'`, which keeps every digit.
   * Heights above about 16 km and longitudes past ±214.7° need `'full'`.
   */
  precision?: ShapePrecision
}

/** The rows of one file as compact arrays. */
export interface CsvTableResult {
  /** Pass it to a `GeoJsonSource` as `data`. One row per row of the file. */
  data: ShapeTable
  /** Empty because CSV has no named layers. */
  layers: string[]
  /** One message per kind of problem, with its count. */
  warnings: string[]
}

const createCsvTableWorker = (): Worker => new Worker(new URL('./csvTableWorker.ts', import.meta.url), { type: 'module', name: 'earthkit csv table' })

/**
 * Read a CSV or TSV file as a `ShapeTable`, the map's binary format. A worker parses and builds, and its arrays move to
 * the page without a copy. It takes the columns `readCsv` takes, and needs `@earthkit/globe`.
 *
 * @example
 * ```ts
 * import { readCsvTable } from '@earthkit/formats/csv-table'
 * import { GeoJsonSource } from '@earthkit/globe/vector'
 *
 * declare const file: File
 * const { data } = await readCsvTable(file)
 * const source = new GeoJsonSource({ id: 'sites', data })
 * ```
 */
export const readCsvTable = (
  file: Blob,
  { createWorker = createCsvTableWorker, precision = 'centimeter', signal, ...columns }: ReadCsvTableOptions = {},
): Promise<CsvTableResult> => readFeatureTable({ parse: parseCsv, request: { file, options: columns, precision }, createWorker, label: 'CSV', signal })
