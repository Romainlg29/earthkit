import type { FeatureCollection, Geometry } from 'geojson'

import { AssembleMessage } from './largeMessage.js'
import { parseGeoJson, type ReadSummary } from './parseGeoJson.js'
import type { Reply, WorkerReply } from './readMessages.js'
import type { GeoJsonFeature } from './validate.js'
import { yieldToPage } from './yieldToPage.js'

export { writeGeoJson, type WriteGeoJsonOptions } from './writeGeoJson.js'

/** How to run or stop one GeoJSON import. */
export interface ReadGeoJsonOptions {
  /** A fresh worker for a different bundler, or null to parse on the page. By default, files up to 2 KiB stay on the page. */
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

const workerError = (reason: string): Error =>
  new Error(`GeoJSON worker failed (${reason}). Pass createWorker for your bundler, or createWorker: null to read on the page.`)

const append = (output: GeoJsonFeature[], values: GeoJsonFeature[]): void => {
  for (let index = 0; index < values.length; index++) output.push(values[index]!)
}

const readInWorker = async (file: Blob, createWorker: () => Worker, features: GeoJsonFeature[], signal?: AbortSignal): Promise<ReadSummary> => {
  const { promise, resolve, reject } = Promise.withResolvers<ReadSummary>()
  const cancel = () => reject(signal?.reason)
  const assembler = new AssembleMessage()
  let worker: Worker

  try {
    worker = createWorker()
  } catch (error) {
    throw workerError((error as Error).message)
  }

  try {
    signal?.throwIfAborted()
    signal?.addEventListener('abort', cancel, { once: true })
    worker.onerror = event => {
      event.preventDefault()
      reject(workerError(event.message))
    }
    worker.onmessageerror = () => reject(workerError('unreadable message'))
    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (signal?.aborted === true) return

      try {
        const message = data.kind === 'fragment' ? (assembler.receive(data) as Reply | undefined) : data

        if (message?.kind === 'error') reject(new Error(message.message))
        else if (message?.kind === 'done') resolve(message.summary)
        else {
          if (message !== undefined) append(features, message.features)

          worker.postMessage(null)
        }
      } catch (error) {
        reject(error)
      }
    }
    worker.postMessage(file)

    return await promise
  } finally {
    signal?.removeEventListener('abort', cancel)
    worker.onmessage = null
    worker.onmessageerror = null
    worker.onerror = null
    worker.terminate()
  }
}

const readOnPage = (file: Blob, features: GeoJsonFeature[], signal?: AbortSignal): Promise<ReadSummary> => {
  let start = performance.now()

  return parseGeoJson(
    file,
    ({ features: piece }) => {
      append(features, piece)
      if (performance.now() - start < 3) return

      return yieldToPage().then(() => {
        start = performance.now()
      })
    },
    signal,
  )
}

/**
 * Read a UTF-8 Blob or File as GeoJSON or newline-delimited GeoJSON. A geometry or feature becomes a collection.
 * By default, files over 2 KiB stream in a dedicated worker that stops when the read ends.
 * Use strings for ids outside the safe integer range.
 * For display alone, give GeoJsonSource an object URL for a plain GeoJSON file instead.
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
  const features: GeoJsonFeature[] = []
  const summary = await (createWorker === null ? readOnPage(file, features, signal) : readInWorker(file, createWorker, features, signal))
  const { collection, missingGeometry, multipleCollections } = summary
  const warnings: string[] = []

  if (missingGeometry > 0) {
    warnings.push(`${missingGeometry} ${missingGeometry === 1 ? 'feature has' : 'features have'} no geometry. Add a geometry to show each one on the map.`)
  }

  if (multipleCollections) warnings.push('Combined records into one collection. Read collections separately to keep their individual metadata.')

  collection.features = features

  return { data: collection, layers: [], warnings }
}
