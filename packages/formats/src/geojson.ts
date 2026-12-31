import type { FeatureCollection, Geometry } from 'geojson'

import type { SplitReply } from './batchSender.js'
import { readOnPage } from './readOnPage.js'
import { RecordReader } from './RecordReader.js'
import { runWorker } from './workerJob.js'

export { writeGeoJson, type WriteGeoJsonOptions } from './writeGeoJson.js'

/** How to run or stop one GeoJSON import. */
export interface ReadGeoJsonOptions {
  /** A fresh worker for a different bundler, or null to do all the work on the page. By default, files up to 2 KiB stay on the page. */
  createWorker?: (() => Worker) | null
  /** Aborting stops the read and rejects the promise with the signal's reason. */
  signal?: AbortSignal
}

/** The contents of one file in WGS 84, longitude first. */
export interface GeoJsonResult {
  /** Includes features with null geometry. Heights keep their original values. */
  data: FeatureCollection<Geometry | null>
  /** Empty because GeoJSON has no named layers. */
  layers: string[]
  /** One message counts all features without a geometry. */
  warnings: string[]
}

// For tiny inputs starting a module worker takes longer than the read itself.
const PAGE_READ_BYTES = 2 * 1024
const createGeoJsonWorker = (): Worker => new Worker(new URL('./geoJsonWorker.ts', import.meta.url), { type: 'module', name: 'earthkit geojson' })

const readInWorker = (file: Blob, createWorker: () => Worker, signal?: AbortSignal): Promise<RecordReader> => {
  const reader = new RecordReader()

  // Each message is a task of its own, so the browser can paint between two batches
  return runWorker<SplitReply, RecordReader>(
    createWorker,
    file,
    ({ batch, error }, worker, resolve) => {
      if (error !== undefined) throw new Error(error)

      if (batch === undefined) {
        resolve(reader)

        return
      }

      reader.read(batch)
      worker.postMessage(null)
    },
    { signal },
  )
}

/**
 * Read a UTF-8 Blob or File as GeoJSON objects to edit, measure or convert. A geometry or feature becomes a collection.
 * It also takes newline-delimited GeoJSON. Files over 2 KiB stream through a worker, and the page parses small pieces with
 * pauses between them. Use strings for ids outside the safe integer range.
 * To show a file on the map, `readGeoJsonTable` takes less time and memory.
 *
 * @example
 * ```ts
 * import { readGeoJson } from '@earthkit/formats/geojson'
 *
 * declare const file: File
 * const { data, warnings } = await readGeoJson(file)
 * console.log(data.features.length, warnings)
 * ```
 */
export const readGeoJson = async (
  file: Blob,
  { createWorker = file.size <= PAGE_READ_BYTES ? null : createGeoJsonWorker, signal }: ReadGeoJsonOptions = {},
): Promise<GeoJsonResult> => {
  signal?.throwIfAborted()
  const reader = await (createWorker === null ? readOnPage(file, signal) : readInWorker(file, createWorker, signal))

  return { ...reader.finish(), layers: [] }
}
