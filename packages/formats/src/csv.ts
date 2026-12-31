import type { FeatureCollection, Geometry } from 'geojson'

import { parseCsv, type CsvColumns } from './csv/parseCsv.js'
import { readFeatures } from './features/readFeatures.js'

export type { CsvColumns } from './csv/parseCsv.js'
export { writeCsv, type WriteCsvOptions } from './csv/writeCsv.js'

/** Which columns hold what, and how to run or stop the read. */
export interface ReadCsvOptions extends CsvColumns {
  /** A fresh worker for a different bundler, or null to do all the work on the page. */
  createWorker?: (() => Worker) | null
  /** Aborting stops the read and rejects the promise with the signal's reason. */
  signal?: AbortSignal
}

/** The rows of one file as features. */
export interface CsvResult {
  /** One feature per row, in order. A row without coordinates has a null geometry. */
  data: FeatureCollection<Geometry | null>
  /** Empty because CSV has no named layers. */
  layers: string[]
  /** One message per kind of problem, with its count. */
  warnings: string[]
}

const createCsvWorker = (): Worker => new Worker(new URL('./csvWorker.ts', import.meta.url), { type: 'module', name: 'earthkit csv' })

/**
 * Read a CSV or TSV Blob or File as GeoJSON features, in a worker. Points come from longitude and latitude columns in
 * WGS 84, or any geometry from a WKT column. The first row names the columns; cells become properties.
 * To show a file on the map, `readCsvTable` takes less time and memory.
 *
 * @example
 * ```ts
 * import { readCsv } from '@earthkit/formats/csv'
 *
 * declare const file: File
 * const { data, warnings } = await readCsv(file, { idColumn: 'code' })
 * console.log(data.features.length, warnings)
 * ```
 */
export const readCsv = (file: Blob, { createWorker = createCsvWorker, signal, ...columns }: ReadCsvOptions = {}): Promise<CsvResult> =>
  readFeatures({ file, parse: parseCsv, options: columns, createWorker, label: 'CSV', signal })
