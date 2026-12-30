/** The main thread's side of the shape table worker: the builds waiting for it, and what happens when it fails. */

import { ShapeTable } from '../ShapeTable.js'
import { isShared, parseShapeTable, type ShapeTableSource } from './parseShapeTable.js'
import type { ShapeTableRequest, ShapeTableResponse } from './shapeTableTasks.js'
import type { ShapePrecision, ShapeTableTransferable } from './types.js'

/** An idle worker is ended after this long, which gives its heap back: parsing a large file leaves a large one. */
export const IDLE_WORKER_MILLISECONDS = 1000
/** A worker silent for this long after it started is warned about: it is probably not the shape table worker. */
export const SILENT_WORKER_MILLISECONDS = 10_000

export interface ShapeTableJob {
  source: ShapeTableSource
  precision: ShapePrecision | undefined
  transfer: boolean
  signal: AbortSignal | undefined
}

interface Pending {
  job: ShapeTableJob
  resolve: (table: ShapeTable) => void
  reject: (reason: unknown) => void
}

/** The bytes to post and their transfer list: shared memory and a view over part of a buffer are copied. */
const messageOf = ({ source, transfer }: ShapeTableJob): { source: ShapeTableSource; transfer: ArrayBuffer[] } => {
  if (typeof source === 'string' || source instanceof Blob) return { source, transfer: [] }

  if (source instanceof ArrayBuffer) return { source, transfer: transfer ? [source] : [] }

  if (!isShared(source) && source.byteLength === source.buffer.byteLength) {
    return { source, transfer: transfer ? [source.buffer as ArrayBuffer] : [] }
  }

  const part = new Uint8Array(source)

  return { source: part, transfer: [part.buffer] }
}

const answer = ({ resolve, reject }: Pending, table: ShapeTableTransferable | undefined, message: string | undefined): void => {
  if (table === undefined) return reject(new Error(message))

  try {
    resolve(ShapeTable.fromTransferable(table))
  } catch (error) {
    reject(error)
  }
}

export class ShapeTableWorkerHost {
  protected readonly createWorker: () => Worker
  protected worker: Worker | null = null
  protected isReady = false
  /** Set once a worker could not start or load: every build from then on runs on the main thread. */
  protected hasFailed = false
  protected readonly pending = new Map<number, Pending>()
  protected nextId = 0
  protected idleTimer: ReturnType<typeof setTimeout> | undefined
  protected silenceTimer: ReturnType<typeof setTimeout> | undefined

  constructor(createWorker: () => Worker) {
    this.createWorker = createWorker
  }

  static buildHere({ source, precision, signal }: ShapeTableJob): Promise<ShapeTable> {
    return parseShapeTable(source, precision, signal)
  }

  build(job: ShapeTableJob): Promise<ShapeTable> {
    clearTimeout(this.idleTimer)
    if (!this.start()) return ShapeTableWorkerHost.buildHere(job)

    const id = this.nextId++

    return new Promise((resolve, reject) => {
      const abort = (): void => this.abort(id)
      const settle = (): void => job.signal?.removeEventListener('abort', abort)
      const pending: Pending = {
        job,
        resolve: table => {
          settle()
          resolve(table)
        },
        reject: reason => {
          settle()
          reject(reason as Error)
        },
      }

      job.signal?.addEventListener('abort', abort, { once: true })
      this.pending.set(id, pending)
      if (this.isReady) this.post(id, pending)
    })
  }

  /** Whether a worker runs, starting one when none does. */
  protected start(): boolean {
    if (this.worker !== null || this.hasFailed) return this.worker !== null

    try {
      this.worker = this.createWorker()
    } catch (error) {
      this.lose(`it did not start (${(error as Error).message})`)

      return false
    }

    this.worker.onmessage = ({ data }: MessageEvent<ShapeTableResponse>) => this.receive(data)
    // A module worker that cannot load (a bundler that does not follow `new URL(…, import.meta.url)`, a CSP) fails here
    this.worker.onerror = event => this.lose(event.message || 'it did not load')
    this.worker.onmessageerror = () => this.lose('an answer could not be read')
    // No fallback on a timer: a slow network may still be loading it
    this.silenceTimer = setTimeout(() => {
      console.warn(
        `buildShapeTable: no answer from the shape table worker after ${SILENT_WORKER_MILLISECONDS / 1000} s; check that createWorker ` +
          'starts @earthkit/globe/shape-table-worker, or pass createWorker: null to build on the main thread.',
      )
    }, SILENT_WORKER_MILLISECONDS)

    return true
  }

  protected post(id: number, pending: Pending): void {
    try {
      const { source, transfer } = messageOf(pending.job)
      const request: ShapeTableRequest = { id, source, precision: pending.job.precision }

      this.worker!.postMessage(request, transfer)
    } catch (error) {
      this.pending.delete(id)
      pending.reject(error)
      this.rest()
    }
  }

  protected receive({ id, table, error }: ShapeTableResponse): void {
    if (id === -1) {
      clearTimeout(this.silenceTimer)
      this.isReady = true
      for (const [waiting, pending] of this.pending) this.post(waiting, pending)

      return
    }

    const pending = this.pending.get(id)

    if (pending === undefined) return

    this.pending.delete(id)
    answer(pending, table, error)
    this.rest()
  }

  protected abort(id: number): void {
    const pending = this.pending.get(id)

    if (pending === undefined) return

    this.pending.delete(id)
    pending.reject(pending.job.signal!.reason)
    // A parse cannot be interrupted, only ended with its worker
    if (this.pending.size === 0) this.end()
  }

  /** Ends the worker after a while without builds. */
  protected rest(): void {
    if (this.pending.size === 0) this.idleTimer = setTimeout(() => this.end(), IDLE_WORKER_MILLISECONDS)
  }

  protected end(): void {
    clearTimeout(this.idleTimer)
    clearTimeout(this.silenceTimer)

    if (this.worker !== null) {
      // An event already queued by this worker must not reach the next one's builds
      this.worker.onmessage = null
      this.worker.onerror = null
      this.worker.onmessageerror = null
      this.worker.terminate()
    }

    this.worker = null
    this.isReady = false
  }

  /**
   * A worker that never loaded leaves every build to the main thread. One that crashed had the file: the waiting builds
   * are rejected, as parsing it on the page would likely crash that too, and the next build starts a new worker.
   */
  protected lose(reason: string): void {
    const hadLoaded = this.isReady
    const waiting = [...this.pending.values()]

    this.pending.clear()
    this.end()

    if (hadLoaded) {
      const error = new Error(
        `buildShapeTable: the shape table worker failed (${reason}), most likely out of memory; split the file or use vector tiles, then call again.`,
      )

      for (const { reject } of waiting) reject(error)

      return
    }

    console.warn(
      `buildShapeTable: the shape table worker failed (${reason}); building on the main thread from now on. ` +
        "Pass createWorker to start your bundler's worker (check the Content-Security-Policy's worker-src), or createWorker: null to skip it.",
    )
    this.hasFailed = true

    for (const { job, resolve, reject } of waiting) ShapeTableWorkerHost.buildHere(job).then(resolve, reject)
  }
}
