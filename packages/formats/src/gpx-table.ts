import type { ShapePrecision, ShapeTable } from '@earthkit/globe/vector'

import { readFeatureTable } from './features/featureTable.js'
import type { ReadGpxOptions } from './gpx.js'
import { parseGpx } from './gpx/parseGpx.js'

/** How to read heights, build the table, and run or stop the read. */
export interface ReadGpxTableOptions extends ReadGpxOptions {
  /**
   * `'centimeter'` (the default) keeps positions within 1 cm in half the memory of `'full'`, which keeps every digit.
   * Heights above about 16 km and longitudes past ±214.7° need `'full'`.
   */
  precision?: ShapePrecision
}

/** One file as compact arrays. */
export interface GpxTableResult {
  /** Pass it to a `GeoJsonSource` as `data`. */
  data: ShapeTable
  /** Empty because GPX has no named layers. */
  layers: string[]
  /** One message per kind of problem, with its count. */
  warnings: string[]
}

const createGpxTableWorker = (): Worker => new Worker(new URL('./gpxTableWorker.ts', import.meta.url), { type: 'module', name: 'earthkit gpx table' })

/**
 * Read a GPX file as a `ShapeTable`, the map's binary format. A worker parses and builds, and its arrays move to the page
 * without a copy. It needs `@earthkit/globe`.
 *
 * @example
 * ```ts
 * import { readGpxTable } from '@earthkit/formats/gpx-table'
 * import { GeoJsonSource } from '@earthkit/globe/vector'
 *
 * declare const file: File
 * const { data } = await readGpxTable(file)
 * const source = new GeoJsonSource({ id: 'walk', data })
 * ```
 */
export const readGpxTable = (
  file: Blob,
  { createWorker = createGpxTableWorker, precision = 'centimeter', signal, heightOffsetMeters }: ReadGpxTableOptions = {},
): Promise<GpxTableResult> =>
  readFeatureTable({ parse: parseGpx, request: { file, options: { heightOffsetMeters }, precision }, createWorker, label: 'GPX', signal })
