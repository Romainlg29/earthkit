import type { FeatureCollection, Geometry } from 'geojson'

import { readFeatures } from './features/readFeatures.js'
import { parseKml, type KmlReading } from './kml/parseKml.js'

export type { KmlReading } from './kml/parseKml.js'
export { writeKml, type WriteKmlOptions } from './kml/writeKml.js'

/** How to read heights and descriptions, and how to run or stop the read. */
export interface ReadKmlOptions extends KmlReading {
  /** A fresh worker for a different bundler, or null to do all the work on the page. */
  createWorker?: (() => Worker) | null
  /** Aborting stops the read and rejects the promise with the signal's reason. */
  signal?: AbortSignal
}

/** One file's placemarks. */
export interface KmlResult {
  /** One feature per placemark, with `name`, `description`, `folder`, data and simplestyle colours as properties. */
  data: FeatureCollection<Geometry | null>
  /** The folders that hold placemarks, such as `Sites/North`. */
  layers: string[]
  /** One message per kind of problem, with its count. */
  warnings: string[]
}

const createKmlWorker = (): Worker => new Worker(new URL('./kmlWorker.ts', import.meta.url), { type: 'module', name: 'earthkit kml' })

/**
 * Read a KML or KMZ Blob or File as GeoJSON features, in a worker. Network links are not followed, and descriptions come
 * as plain text unless `keepDescriptionHtml`. To show a file on the map, `readKmlTable` takes less memory.
 *
 * @example
 * ```ts
 * import { readKml } from '@earthkit/formats/kml'
 *
 * declare const file: File
 * const { data, layers, warnings } = await readKml(file)
 * console.log(data.features.length, layers, warnings)
 * ```
 */
export const readKml = (file: Blob, { createWorker = createKmlWorker, signal, ...reading }: ReadKmlOptions = {}): Promise<KmlResult> =>
  readFeatures({ file, parse: parseKml, options: reading, createWorker, label: 'KML', signal })
