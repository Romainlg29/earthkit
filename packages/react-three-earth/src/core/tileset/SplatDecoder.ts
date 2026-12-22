import { decodeSpz, type SplatAttribute, type SplatRequest, type SplatResponse } from './decodeSpz.js'

/**
 * Starts the worker shipped with the library that decodes Gaussian splats. Bundlers that do not follow
 * `new Worker(new URL(…, import.meta.url))` can pass their own factory as `createSplatWorker`.
 *
 * @example
 * ```ts
 * import { createSplatWorker, Tileset } from '@earthkit/globe'
 *
 * const tileset = new Tileset({ url: 'https://example.com/capture/tileset.json', createSplatWorker })
 * ```
 */
export const createSplatWorker = (): Worker => {
  // The build rewrites this path to the bundled worker (dist/splat-worker.js).
  return new Worker(new URL('./splatWorker.ts', import.meta.url), { type: 'module', name: 'earthkit splats' })
}

interface Pending {
  bytes: ArrayBuffer
  resolve: (attributes: SplatAttribute[]) => void
  reject: (reason: unknown) => void
}

/**
 * Decodes splats in a worker, started with the first tile that holds some, or on the main thread when it cannot start.
 *
 * @internal
 * @example
 */
export class SplatDecoder {
  /** Undefined before the first tile, null when there is no worker. */
  protected worker: Worker | null | undefined = undefined
  protected readonly pending = new Map<number, Pending>()
  protected nextId = 0

  constructor(protected readonly createWorker: (() => Worker) | null = createSplatWorker) {}

  decode(bytes: ArrayBuffer): Promise<SplatAttribute[]> {
    if (this.worker === undefined) this.worker = this.start()

    const { worker } = this

    if (worker === null) return decodeSpz(bytes)

    const id = this.nextId++

    return new Promise((resolve, reject) => {
      this.pending.set(id, { bytes, resolve, reject })
      // Copied, not transferred: the glTF's buffer stays whole for a retry on the main thread.
      worker.postMessage({ id, bytes } satisfies SplatRequest)
    })
  }

  dispose(): void {
    this.worker?.terminate()
    this.worker = null
    for (const { reject } of this.pending.values()) reject(Object.assign(new Error('the tileset was disposed'), { name: 'AbortError' }))

    this.pending.clear()
  }

  protected start(): Worker | null {
    if (this.createWorker === null) return null

    let worker: Worker

    try {
      worker = this.createWorker()
    } catch (error) {
      this.warn((error as Error).message)

      return null
    }

    worker.onmessage = ({ data }: MessageEvent<SplatResponse>) => {
      const pending = this.pending.get(data.id)

      this.pending.delete(data.id)
      if (data.attributes === undefined) pending?.reject(new Error(data.error))
      else pending?.resolve(data.attributes)
    }
    // A module worker that cannot load fails here, after construction: its tiles are decoded on the main thread instead.
    worker.onerror = event => {
      this.warn(event.message ?? 'it did not load')
      worker.terminate()
      this.worker = null
      const waiting = [...this.pending.values()]

      this.pending.clear()
      for (const { bytes, resolve, reject } of waiting) decodeSpz(bytes).then(resolve, reject)
    }

    return worker
  }

  protected warn(reason: string): void {
    console.warn(
      `Tileset: the splat worker failed (${reason}); decoding splats on the main thread from now on. ` +
        "Pass createSplatWorker to start your bundler's worker, or createSplatWorker: null to skip it.",
    )
  }
}
