import type { ShapePrecision, ShapeTable } from '@earthkit/globe/vector'

import { createProject, projectsOf } from './crs/project.js'
import { readFeatureTable } from './features/featureTable.js'
import type { ReadShapefileOptions } from './shapefile.js'
import { parseShapefile, type ShapefileOptions } from './shp/parseShapefile.js'

/** What to read, how to build the table, and how to run or stop the read. */
export interface ReadShapefileTableOptions extends ReadShapefileOptions {
  /**
   * `'centimeter'` (the default) keeps positions within 1 cm in half the memory of `'full'`, which keeps every digit.
   * Heights above about 16 km and longitudes past ±214.7° need `'full'`.
   */
  precision?: ShapePrecision
}

/** A shapefile as compact arrays. */
export interface ShapefileTableResult {
  /** Pass it to a `GeoJsonSource` as `data`. */
  data: ShapeTable
  /** The names of the shapefiles read. */
  layers: string[]
  /** One message per kind of problem, with its count. */
  warnings: string[]
}

const createShapefileTableWorker = (): Worker =>
  new Worker(new URL('./shapefileTableWorker.ts', import.meta.url), { type: 'module', name: 'earthkit shapefile table' })

/**
 * Read a shapefile as a `ShapeTable`, the map's binary format. A worker reads and builds, and its arrays move to the
 * page without a copy. It needs `@earthkit/globe`.
 *
 * @example
 * ```ts
 * import { readShapefileTable } from '@earthkit/formats/shapefile-table'
 * import { GeoJsonSource } from '@earthkit/globe/vector'
 *
 * declare const zip: File
 * const { data } = await readShapefileTable(zip)
 * const source = new GeoJsonSource({ id: 'parcels', data })
 * ```
 */
export const readShapefileTable = (
  input: Blob | readonly File[],
  {
    createWorker = createShapefileTableWorker,
    precision = 'centimeter',
    signal,
    projection,
    columns,
    idColumn,
    encoding,
    layer,
  }: ReadShapefileTableOptions = {},
): Promise<ShapefileTableResult> => {
  const options: ShapefileOptions = { columns, idColumn, encoding, layer, projects: projectsOf(projection) }
  const project = projection === undefined ? undefined : createProject(projection)

  return readFeatureTable({ parse: parseShapefile, request: { file: input, options, precision }, createWorker, label: 'Shapefile', signal, project })
}
