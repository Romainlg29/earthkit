import type { ShapePrecision, ShapeTable } from '@earthkit/globe/vector'

import { createProject, projectsOf } from './crs/project.js'
import { readFeatureTable } from './features/featureTable.js'
import type { ReadGeoParquetOptions } from './geoparquet.js'
import { parseGeoParquet, type GeoParquetOptions } from './parquet/parseGeoParquet.js'

/** What to read, how to build the table, and how to run or stop the read. */
export interface ReadGeoParquetTableOptions extends ReadGeoParquetOptions {
  /**
   * `'centimeter'` (the default) keeps positions within 1 cm in half the memory of `'full'`, which keeps every digit.
   * Heights above about 16 km and longitudes past ±214.7° need `'full'`.
   */
  precision?: ShapePrecision
}

/** A GeoParquet file as compact arrays. */
export interface GeoParquetTableResult {
  /** Pass it to a `GeoJsonSource` as `data`. */
  data: ShapeTable
  /** Empty because a GeoParquet file holds one layer. */
  layers: string[]
  /** One message per kind of problem, with its count. */
  warnings: string[]
}

const createGeoParquetTableWorker = (): Worker =>
  new Worker(new URL('./geoParquetTableWorker.ts', import.meta.url), { type: 'module', name: 'earthkit geoparquet table' })

/**
 * Read a GeoParquet file as a `ShapeTable`, the map's binary format. A worker reads and builds, and its arrays move to
 * the page without a copy. It needs `@earthkit/globe`.
 *
 * @example
 * ```ts
 * import { readGeoParquetTable } from '@earthkit/formats/geoparquet-table'
 * import { GeoJsonSource } from '@earthkit/globe/vector'
 *
 * declare const file: File
 * const { data } = await readGeoParquetTable(file)
 * const source = new GeoJsonSource({ id: 'buildings', data })
 * ```
 */
export const readGeoParquetTable = (
  file: Blob,
  {
    createWorker = createGeoParquetTableWorker,
    precision = 'centimeter',
    signal,
    projection,
    columns,
    idColumn,
    geometryColumn,
    bounds,
  }: ReadGeoParquetTableOptions = {},
): Promise<GeoParquetTableResult> => {
  const options: GeoParquetOptions = { columns, idColumn, geometryColumn, bounds, projects: projectsOf(projection) }
  const project = projection === undefined ? undefined : createProject(projection)

  return readFeatureTable({ parse: parseGeoParquet, request: { file, options, precision }, createWorker, label: 'GeoParquet', signal, project })
}
