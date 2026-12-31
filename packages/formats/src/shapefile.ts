import type { FeatureCollection, Geometry } from 'geojson'

import { createProject, projectsOf, type ProjectionOption } from './crs/project.js'
import { readFeatures } from './features/readFeatures.js'
import { parseShapefile, type ShapefileOptions, type ShapefileSelection } from './shp/parseShapefile.js'

export type { CoordinateSystem, FeatureProjection } from './crs/coordinateSystem.js'
export type { ProjectionOption } from './crs/project.js'
export type { ShapefileSelection } from './shp/parseShapefile.js'

/** Which attributes and layer to read, how to convert its coordinates, and how to run or stop the read. */
export interface ReadShapefileOptions extends ShapefileSelection {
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

/** A shapefile's features. */
export interface ShapefileResult {
  /** In the file's order, one layer after another. */
  data: FeatureCollection<Geometry | null>
  /** The names of the shapefiles read. */
  layers: string[]
  /** One message per kind of problem, with its count. */
  warnings: string[]
}

const createShapefileWorker = (): Worker => new Worker(new URL('./shapefileWorker.ts', import.meta.url), { type: 'module', name: 'earthkit shapefile' })

/**
 * Read a zipped shapefile, or its `.shp`, `.dbf`, `.prj` and `.cpg` files chosen together, as GeoJSON features, in a worker.
 * To show a file on the map, `readShapefileTable` takes less time and memory.
 *
 * @example
 * ```ts
 * import { readShapefile } from '@earthkit/formats/shapefile'
 *
 * declare const input: HTMLInputElement
 * const { data, warnings } = await readShapefile(Array.from(input.files!))
 * console.log(data.features.length, warnings)
 * ```
 */
export const readShapefile = (
  input: Blob | readonly File[],
  { createWorker = createShapefileWorker, signal, projection, columns, idColumn, encoding, layer }: ReadShapefileOptions = {},
): Promise<ShapefileResult> => {
  const options: ShapefileOptions = { columns, idColumn, encoding, layer, projects: projectsOf(projection) }
  const project = projection === undefined ? undefined : createProject(projection)

  return readFeatures({ file: input, parse: parseShapefile, options, createWorker, label: 'Shapefile', signal, project })
}
