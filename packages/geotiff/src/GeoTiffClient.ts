import type { GeoTiffHeader, GeoTiffLocation, GeoTiffStyle, ReaderRequest, ReaderResponse } from './readerMessages.js'
import type { TilePlan } from './tilePlan.js'

/** Someone waiting for an answer. */
interface PendingRequest {
  resolve(response: ReaderResponse): void
  reject(error: Error): void
}

const aborted = (): DOMException => new DOMException('GeoTIFF tile no longer wanted', 'AbortError')

/**
 * Asks one file's reader, in a worker of its own or, when `createWorker` is null, on the main thread.
 *
 * @internal
 */
export class GeoTiffClient {
  protected readonly pending = new Map<number, PendingRequest>()
  protected readonly worker: Worker | null = null
  protected readonly send: (request: ReaderRequest) => void
  protected requestCount = 0
  protected failure: Error | null = null

  constructor(createWorker: (() => Worker) | null) {
    if (createWorker === null) {
      // Loaded only here: the reader and its decoders weigh a megabyte, which the worker has of its own.
      const answerer = import('./answerRequests.js').then(({ createRequestAnswerer }) => createRequestAnswerer(response => this.receive(response)))

      this.send = request =>
        void answerer.then(
          answer => answer(request),
          (error: unknown) => this.fail(new Error(`its reader did not load (${(error as Error).message}): reload the page.`)),
        )

      return
    }

    try {
      this.worker = createWorker()
    } catch (error) {
      this.send = () => {}
      this.fail(new Error(`its worker did not start (${(error as Error).message}): check \`createWorker\`, or pass null to read on the main thread.`))

      return
    }

    const { worker } = this

    worker.onmessage = ({ data }: MessageEvent<ReaderResponse>) => this.receive(data)
    // A module worker that cannot load (a bundler that does not follow `new URL(…, import.meta.url)`, a CSP) fails here.
    worker.onerror = event => {
      event.preventDefault?.()
      this.fail(
        new Error(`its worker stopped (${event.message ?? 'it did not load'}): pass \`createWorker\` for your bundler, or null to read on the main thread.`),
      )
    }
    this.send = request => worker.postMessage(request)
  }

  async open(location: GeoTiffLocation, style: GeoTiffStyle): Promise<GeoTiffHeader> {
    const response = await this.request(id => ({ kind: 'open', id, location, style }))

    return (response as { header: GeoTiffHeader }).header
  }

  async readTile(plan: TilePlan, signal: AbortSignal): Promise<ImageBitmap | null> {
    const response = await this.request(id => ({ kind: 'tile', id, plan }), signal)

    return (response as { bitmap: ImageBitmap | null }).bitmap
  }

  dispose(): void {
    this.worker?.terminate()
    this.fail(aborted())
  }

  protected request(create: (id: number) => ReaderRequest, signal?: AbortSignal): Promise<ReaderResponse> {
    if (this.failure !== null) return Promise.reject(this.failure)

    if (signal?.aborted === true) return Promise.reject(aborted())

    const id = this.requestCount++

    return new Promise((resolve, reject) => {
      const cancel = (): void => {
        this.pending.delete(id)
        this.send({ kind: 'cancel', id })
        reject(aborted())
      }

      signal?.addEventListener('abort', cancel, { once: true })
      this.pending.set(id, {
        resolve: response => {
          signal?.removeEventListener('abort', cancel)
          resolve(response)
        },
        reject,
      })
      this.send(create(id))
    })
  }

  protected receive(response: ReaderResponse): void {
    const pending = this.pending.get(response.id)

    this.pending.delete(response.id)
    // Cancelled while its answer was on the way.
    if (pending === undefined) {
      if ('bitmap' in response) response.bitmap?.close()

      return
    }

    if ('error' in response) pending.reject(new Error(response.error))
    else pending.resolve(response)
  }

  protected fail(error: Error): void {
    this.failure = error
    for (const { reject } of this.pending.values()) reject(error)

    this.pending.clear()
  }
}
