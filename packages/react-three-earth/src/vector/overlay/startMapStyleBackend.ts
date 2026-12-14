import { InlineMapStyleBackend, WorkerMapStyleBackend, type MapStyleBackend, type MapStyleBackendHost } from '../MapStyleBackend.js'
import { asError } from '../errors.js'
import type { MapStyleProcessorOptions, MapStyleSummary } from '../worker/types.js'

/** What starting a `MapStyleOverlay`'s backend needs from the overlay. */
export interface MapStyleBackendStart {
  /** Starts the worker; null processes on the main thread. */
  createWorker: (() => Worker) | null
  host: MapStyleBackendHost
  /** The style as it is now: each backend starts from a fresh one. */
  takeSnapshot: () => MapStyleProcessorOptions
  /** Holds the backend being started, so changes made meanwhile reach it and `dispose` stops it. */
  setBackend: (backend: MapStyleBackend | null) => void
  isDisposed: () => boolean
}

/** Starts the worker backend; null when there is no worker or it failed (it is then disposed). */
const startInWorker = async (start: MapStyleBackendStart): Promise<MapStyleSummary | null> => {
  const { createWorker } = start

  if (createWorker === null || typeof Worker === 'undefined') return null

  let backend: WorkerMapStyleBackend | null = null

  try {
    backend = new WorkerMapStyleBackend(createWorker(), start.host)
    start.setBackend(backend)

    return await backend.init(start.takeSnapshot())
  } catch (error) {
    if (start.isDisposed()) return null

    console.warn(`MapStyleSource: the vector tile worker did not start, tiles are processed on the main thread. ${asError(error).message}`)
    backend?.dispose()
    start.setBackend(null)

    return null
  }
}

/**
 * Starts a `MapStyleOverlay`'s backend: in the worker, or on the main thread when there is none or it failed. Resolves
 * to the style's summary; null when the overlay was disposed meanwhile.
 *
 * @internal
 */
export const startMapStyleBackend = async (start: MapStyleBackendStart): Promise<MapStyleSummary | null> => {
  const fromWorker = await startInWorker(start)

  if (fromWorker !== null || start.isDisposed()) return fromWorker

  const backend = new InlineMapStyleBackend(start.host)

  start.setBackend(backend)

  // A fresh snapshot: changes sent to a worker that failed are in it
  return backend.init(start.takeSnapshot())
}

/** Warns about the style layers the backend skipped, stating why a layer is skipped. */
export const warnSkippedLayers = (summary: MapStyleSummary): void => {
  if (summary.skippedLayers.length === 0) return

  console.warn(
    `MapStyleSource: ${summary.skippedLayers.length} style layers are skipped: ${summary.skippedLayers.join(', ')}. ` +
      'An expression did not compile, or they read a source of the wrong kind (a hillshade needs a raster-dem source, a raster layer a raster source, the others a vector or GeoJSON source).',
  )
}
