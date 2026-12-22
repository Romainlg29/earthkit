/** How long a download that failed waits before each new try. */
const RETRY_DELAYS_MILLISECONDS = [500, 2000, 5000]
/** Downloads given up in a row before the server is taken to be down: from then on each is tried once, until one succeeds. */
const GIVEN_UP_LIMIT = 8

/** Runs a download, and again when it fails. Rejects with its last error, or with the signal's reason as soon as that aborts. */
export type DownloadRetry = <Value>(download: () => Promise<Value>, signal?: AbortSignal | null) => Promise<Value>

const waitFor = (milliseconds: number, signal: AbortSignal | null | undefined): Promise<void> => {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal!.reason as Error)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, milliseconds)

    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * A retry for the downloads of one source: a tile whose request fails is asked for again three times over 7.5 seconds,
 * loading meanwhile, so what it replaces stays drawn. A source whose server is down does not hold up `load` that long
 * for every level of its tiles.
 *
 * @internal
 */
export const createDownloadRetry = (): DownloadRetry => {
  let givenUp = 0

  return async (download, signal) => {
    for (let failures = 0; ; failures++) {
      try {
        const value = await download()

        givenUp = 0

        return value
      } catch (error) {
        signal?.throwIfAborted()
        const delay = RETRY_DELAYS_MILLISECONDS[failures]

        if (delay === undefined) givenUp++

        if (delay === undefined || givenUp >= GIVEN_UP_LIMIT || (error as Error | undefined)?.name === 'AbortError') throw error

        await waitFor(delay, signal)
      }
    }
  }
}
