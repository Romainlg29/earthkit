import type { FeatureCollection, Geometry } from 'geojson'

import { readFeatures } from './features/readFeatures.js'
import { parseGpx, type GpxHeights } from './gpx/parseGpx.js'

export type { GpxHeights } from './gpx/parseGpx.js'
export { writeGpx, type WriteGpxOptions } from './gpx/writeGpx.js'

/** How to read heights, and how to run or stop the read. */
export interface ReadGpxOptions extends GpxHeights {
  /** A fresh worker for a different bundler, or null to do all the work on the page. */
  createWorker?: (() => Worker) | null
  /** Aborting stops the read and rejects the promise with the signal's reason. */
  signal?: AbortSignal
}

/** One file's waypoints, routes and tracks. */
export interface GpxResult {
  /** `properties.gpxType` says which each is. A track's times are in `properties.coordinateProperties.times`. */
  data: FeatureCollection<Geometry | null>
  /** Empty because GPX has no named layers. */
  layers: string[]
  /** One message per kind of problem, with its count. */
  warnings: string[]
}

const createGpxWorker = (): Worker => new Worker(new URL('./gpxWorker.ts', import.meta.url), { type: 'module', name: 'earthkit gpx' })

/**
 * Read a GPX Blob or File as GeoJSON features, in a worker: waypoints as points, routes as lines, and tracks as lines with
 * a part per segment, keeping their times and sensor values. To show a file on the map, `readGpxTable` takes less memory.
 *
 * @example
 * ```ts
 * import { readGpx } from '@earthkit/formats/gpx'
 *
 * declare const file: File
 * const { data } = await readGpx(file)
 * console.log(data.features.map(feature => feature.properties?.name))
 * ```
 */
export const readGpx = (file: Blob, { createWorker = createGpxWorker, signal, heightOffsetMeters }: ReadGpxOptions = {}): Promise<GpxResult> =>
  readFeatures({ file, parse: parseGpx, options: { heightOffsetMeters }, createWorker, label: 'GPX', signal })
