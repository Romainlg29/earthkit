import { ShapeTable, type ShapePrecision } from '@earthkit/globe/vector'

import { tableOf, type TableReply, type TableRequest } from './buildTable.js'
import type { ReadGeoJsonOptions } from './geojson.js'
import { readOnPage } from './readOnPage.js'
import { runWorker } from './workerJob.js'

/** How to build the table, and how to run or stop the read. */
export interface ReadGeoJsonTableOptions extends ReadGeoJsonOptions {
  /**
   * `'centimeter'` (the default) keeps positions within 1 cm in half the memory of `'full'`, which keeps every digit.
   * Heights above about 16 km, such as satellites', and longitudes past ±214.7° need `'full'`.
   */
  precision?: ShapePrecision
}

/** The contents of one file in WGS 84, as compact arrays. */
export interface GeoJsonTableResult {
  /** Pass it to a `GeoJsonSource` as `data`. Features without a geometry have a row too. */
  data: ShapeTable
  /** Empty because GeoJSON has no named layers. */
  layers: string[]
  /** One message counts all features without a geometry. */
  warnings: string[]
}

const createGeoJsonTableWorker = (): Worker =>
  new Worker(new URL('./geoJsonTableWorker.ts', import.meta.url), { type: 'module', name: 'earthkit geojson table' })

/**
 * Read a GeoJSON or newline-delimited GeoJSON file as a `ShapeTable`, the map's binary format. A worker parses and builds,
 * and its arrays move to the page without a copy, so even a large file does not hold the page. It needs `@earthkit/globe`.
 * A table keeps ids, properties and heights, but not `bbox` or other extra members, and refuses a GeometryCollection and
 * positions of more than three numbers: use `readGeoJson` for those, or to edit the features.
 *
 * @example
 * ```ts
 * import { readGeoJsonTable } from '@earthkit/formats/geojson-table'
 * import { GeoJsonSource } from '@earthkit/globe/vector'
 *
 * declare const file: File
 * const { data } = await readGeoJsonTable(file)
 * const source = new GeoJsonSource({ id: 'survey', data })
 * ```
 */
export const readGeoJsonTable = async (
  file: Blob,
  { createWorker = createGeoJsonTableWorker, precision = 'centimeter', signal }: ReadGeoJsonTableOptions = {},
): Promise<GeoJsonTableResult> => {
  signal?.throwIfAborted()

  if (createWorker === null) {
    const { table, warnings } = tableOf(await readOnPage(file, signal), precision)

    return { data: table, layers: [], warnings }
  }

  const request: TableRequest = { file, precision }

  return runWorker<TableReply, GeoJsonTableResult>(
    createWorker,
    request,
    ({ table, warnings = [], error }, _worker, resolve) => {
      if (table === undefined) throw new Error(error)

      resolve({ data: ShapeTable.fromTransferable(table), layers: [], warnings })
    },
    { signal },
  )
}
