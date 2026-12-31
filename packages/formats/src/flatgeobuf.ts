import type { FeatureCollection, Geometry } from 'geojson'

import { readFeatures } from './features/readFeatures.js'
import { parseFlatGeobuf, type FlatGeobufColumns } from './fgb/parseFlatGeobuf.js'

export type { FlatGeobufColumns } from './fgb/parseFlatGeobuf.js'

/** Which columns to keep, and how to run or stop the read. */
export interface ReadFlatGeobufOptions extends FlatGeobufColumns {
  /** A fresh worker for a different bundler, or null to do all the work on the page. */
  createWorker?: (() => Worker) | null
  /** Aborting stops the read and rejects the promise with the signal's reason. */
  signal?: AbortSignal
}

/** One file's features. */
export interface FlatGeobufResult {
  /** In the file's order, which an indexed file sorts by place. */
  data: FeatureCollection<Geometry | null>
  /** Empty because a FlatGeobuf file holds one layer. */
  layers: string[]
  /** One message per kind of problem, with its count. */
  warnings: string[]
}

const createFlatGeobufWorker = (): Worker => new Worker(new URL('./flatGeobufWorker.ts', import.meta.url), { type: 'module', name: 'earthkit flatgeobuf' })

/**
 * Read a FlatGeobuf Blob or File as GeoJSON features, in a worker. It streams the file and takes WGS 84 data only.
 * To show a file on the map, `readFlatGeobufTable` takes less time and memory.
 *
 * @example
 * ```ts
 * import { readFlatGeobuf } from '@earthkit/formats/flatgeobuf'
 *
 * declare const file: File
 * const { data } = await readFlatGeobuf(file, { columns: ['name'] })
 * console.log(data.features.length)
 * ```
 */
export const readFlatGeobuf = (
  file: Blob,
  { createWorker = createFlatGeobufWorker, signal, columns, idColumn }: ReadFlatGeobufOptions = {},
): Promise<FlatGeobufResult> => readFeatures({ file, parse: parseFlatGeobuf, options: { columns, idColumn }, createWorker, label: 'FlatGeobuf', signal })
