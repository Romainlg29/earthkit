/**
 * Runs one job in a worker of its own, which ends with the job, its failure or the signal.
 * `receive` gets each message until it settles the job.
 * @internal
 */
export const runWorker = async <Message, Result>(
  createWorker: () => Worker,
  request: unknown,
  receive: (message: Message, worker: Worker, resolve: (result: Result) => void, reject: (error: unknown) => void) => void,
  { signal, label = 'GeoJSON' }: { signal?: AbortSignal; label?: string } = {},
): Promise<Result> => {
  const { promise, resolve, reject } = Promise.withResolvers<Result>()
  const cancel = (): void => reject(signal?.reason)
  const fail = (reason: string): void => reject(workerError(label, reason))
  let worker: Worker

  try {
    worker = createWorker()
  } catch (error) {
    throw workerError(label, (error as Error).message)
  }

  try {
    signal?.throwIfAborted()
    signal?.addEventListener('abort', cancel, { once: true })
    worker.onerror = event => {
      event.preventDefault()
      // A worker that cannot load gives no message
      fail(event.message || 'it did not load')
    }
    worker.onmessageerror = () => fail('unreadable message')
    worker.onmessage = ({ data }: MessageEvent<Message>) => {
      if (signal?.aborted === true) return

      try {
        receive(data, worker, resolve, reject)
      } catch (error) {
        reject(error)
      }
    }
    worker.postMessage(request)

    return await promise
  } finally {
    signal?.removeEventListener('abort', cancel)
    worker.onmessage = null
    worker.onmessageerror = null
    worker.onerror = null
    worker.terminate()
  }
}

const workerError = (label: string, reason: string): Error =>
  new Error(`${label} worker failed (${reason}). Pass createWorker for your bundler, or createWorker: null to read on the page.`)
