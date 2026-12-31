import type { FeatureCollection, Geometry } from 'geojson'

import { createProject, projectsOf, type ProjectionOption } from './crs/project.js'
import { readFeatures } from './features/readFeatures.js'
import { parseGeoParquet, type GeoParquetOptions, type GeoParquetSelection } from './parquet/parseGeoParquet.js'

export type { CoordinateSystem, FeatureProjection } from './crs/coordinateSystem.js'
export type { ProjectionOption } from './crs/project.js'
export type { Bounds } from './parquet/bounds.js'
export type { GeoParquetSelection } from './parquet/parseGeoParquet.js'

/** Which columns and area to read, how to convert its coordinates, and how to run or stop the read. */
export interface ReadGeoParquetOptions extends GeoParquetSelection {
  /**
   * For files in a map grid: a proj4 converter, or a function that makes one for the file's system, such as
   * `({ definition }) => proj4(definition)`. Longitude and latitude and Web Mercator need none.
   */
  projection?: ProjectionOption
  /** A fresh worker for a different bundler, or null to do all the work on the page. */
  createWorker?: (() => Worker) | null
  /** Aborting stops the read and rejects the promise with the signal's reason. */
  signal?: AbortSignal
}

/** A GeoParquet file's features. */
export interface GeoParquetResult {
  /** In the file's order. */
  data: FeatureCollection<Geometry | null>
  /** Empty because a GeoParquet file holds one layer. */
  layers: string[]
  /** One message per kind of problem, with its count. */
  warnings: string[]
}

const createGeoParquetWorker = (): Worker => new Worker(new URL('./geoParquetWorker.ts', import.meta.url), { type: 'module', name: 'earthkit geoparquet' })

/**
 * Read a GeoParquet Blob or File as GeoJSON features, in a worker. Only the columns asked for and, with `bounds`, the row
 * groups near them are read. To show a file on the map, `readGeoParquetTable` takes less time and memory.
 *
 * @example
 * ```ts
 * import { readGeoParquet } from '@earthkit/formats/geoparquet'
 *
 * declare const file: File
 * const { data } = await readGeoParquet(file, { columns: ['name'], bounds: [2.2, 48.8, 2.5, 48.9] })
 * console.log(data.features.length)
 * ```
 */
export const readGeoParquet = (
  file: Blob,
  { createWorker = createGeoParquetWorker, signal, projection, columns, idColumn, geometryColumn, bounds }: ReadGeoParquetOptions = {},
): Promise<GeoParquetResult> => {
  const options: GeoParquetOptions = { columns, idColumn, geometryColumn, bounds, projects: projectsOf(projection) }
  const project = projection === undefined ? undefined : createProject(projection)

  return readFeatures({ file, parse: parseGeoParquet, options, createWorker, label: 'GeoParquet', signal, project })
}
