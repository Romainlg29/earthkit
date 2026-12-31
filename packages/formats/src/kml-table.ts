import type { ShapePrecision, ShapeTable } from '@earthkit/globe/vector'

import { readFeatureTable } from './features/featureTable.js'
import type { ReadKmlOptions } from './kml.js'
import { parseKml } from './kml/parseKml.js'

/** How to read the file, build the table, and run or stop the read. */
export interface ReadKmlTableOptions extends ReadKmlOptions {
  /**
   * `'centimeter'` (the default) keeps positions within 1 cm in half the memory of `'full'`, which keeps every digit.
   * Heights above about 16 km and longitudes past ±214.7° need `'full'`.
   */
  precision?: ShapePrecision
}

/** One file as compact arrays. */
export interface KmlTableResult {
  /** Pass it to a `GeoJsonSource` as `data`. */
  data: ShapeTable
  /** The folders that hold placemarks, such as `Sites/North`. */
  layers: string[]
  /** One message per kind of problem, with its count. */
  warnings: string[]
}

const createKmlTableWorker = (): Worker => new Worker(new URL('./kmlTableWorker.ts', import.meta.url), { type: 'module', name: 'earthkit kml table' })

/**
 * Read a KML or KMZ file as a `ShapeTable`, the map's binary format. A worker parses and builds, and its arrays move to
 * the page without a copy. It needs `@earthkit/globe`.
 *
 * @example
 * ```ts
 * import { readKmlTable } from '@earthkit/formats/kml-table'
 * import { GeoJsonSource } from '@earthkit/globe/vector'
 *
 * declare const file: File
 * const { data } = await readKmlTable(file)
 * const source = new GeoJsonSource({ id: 'places', data })
 * ```
 */
export const readKmlTable = (
  file: Blob,
  { createWorker = createKmlTableWorker, precision = 'centimeter', signal, ...reading }: ReadKmlTableOptions = {},
): Promise<KmlTableResult> => readFeatureTable({ parse: parseKml, request: { file, options: reading, precision }, createWorker, label: 'KML', signal })
