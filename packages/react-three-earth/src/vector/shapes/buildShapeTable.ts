/** `buildShapeTable`: a `ShapeTable` built in a worker of its own, started on first use and ended when idle. */

import type { ShapeTable, ShapeTableOptions } from '../ShapeTable.js'
import { isShapeTableSource, type ShapeTableSource } from './parseShapeTable.js'
import { ShapeTableWorkerHost, type ShapeTableJob } from './ShapeTableWorkerHost.js'

/**
 * Starts the shape table worker shipped with the library. Bundlers that do not follow
 * `new Worker(new URL(…, import.meta.url))` can pass their own factory as `createWorker`.
 *
 * @example
 * ```ts
 * import { buildShapeTable, createShapeTableWorker } from '@earthkit/globe/vector'
 *
 * declare const file: Blob
 *
 * // A bundler that does not follow `new Worker(new URL(...))` can pass its own factory instead.
 * const table = await buildShapeTable(file, { createWorker: createShapeTableWorker })
 * ```
 */
export const createShapeTableWorker = (): Worker => {
  // The build rewrites this path to the bundled worker (dist/shape-table-worker.js).
  return new Worker(new URL('./shapeTableWorker.ts', import.meta.url), { type: 'module', name: 'earthkit shape tables' })
}

/**
 * Options of `buildShapeTable`: the table's `precision`, and how the work runs.
 *
 * @example
 * ```ts
 * import type { ShapeTableBuildOptions } from '@earthkit/globe/vector'
 *
 * const options: ShapeTableBuildOptions = { precision: 'full', signal: AbortSignal.timeout(30_000) }
 * ```
 */
export interface ShapeTableBuildOptions extends ShapeTableOptions {
  /** Rejects with the signal's reason; the worker is ended when nothing else waits for it. */
  signal?: AbortSignal
  /**
   * Moves the bytes' buffer to the worker instead of copying it: it is empty afterwards. Default: false, the buffer
   * stays yours (do not change it before the table resolves). A view over part of a buffer is always copied.
   */
  transfer?: boolean
  /**
   * Starts the worker; null builds on the main thread. Default: the shipped worker where workers exist. Pass the same
   * function every time: each new one starts a worker of its own.
   */
  createWorker?: (() => Worker) | null
}

/** One host per factory, so builds share their worker. */
const hosts = new WeakMap<() => Worker, ShapeTableWorkerHost>()

const hostOf = (createWorker: () => Worker): ShapeTableWorkerHost => {
  let host = hosts.get(createWorker)

  if (host === undefined) hosts.set(createWorker, (host = new ShapeTableWorkerHost(createWorker)))

  return host
}

/**
 * Builds a `ShapeTable` from a GeoJSON file without parsing it on the main thread: a worker decodes, parses and builds,
 * and the table's arrays come back without a copy. Pass `await response.blob()` to copy nothing either way. Fetch the
 * file yourself, up to about 512 MB; errors are those of `ShapeTable.fromGeoJson`, plus a crashed worker's.
 *
 * @example
 * ```ts
 * import { buildShapeTable, GeoJsonSource } from '@earthkit/globe/vector'
 *
 * const response = await fetch('https://example.com/roads.geojson')
 * const table = await buildShapeTable(await response.blob())
 * const roads = new GeoJsonSource({ id: 'roads', data: table })
 * ```
 */
export const buildShapeTable = (source: ShapeTableSource, options: ShapeTableBuildOptions = {}): Promise<ShapeTable> => {
  const { signal, createWorker = typeof Worker === 'undefined' ? null : createShapeTableWorker } = options

  if (signal?.aborted === true) return Promise.reject(signal.reason as Error)

  // `response.json()` is `any`, so parsed objects compile
  if (!isShapeTableSource(source)) {
    return Promise.reject(
      new TypeError('buildShapeTable: pass a Blob, an ArrayBuffer, a Uint8Array or a string; for parsed GeoJSON use ShapeTable.fromGeoJson(data).'),
    )
  }

  const job: ShapeTableJob = { source, precision: options.precision, transfer: options.transfer === true, signal }

  return createWorker === null ? ShapeTableWorkerHost.buildHere(job) : hostOf(createWorker).build(job)
}
