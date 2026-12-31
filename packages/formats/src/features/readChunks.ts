// A Blob's stream can hand over megabytes at once.
const CHUNK_BYTES = 64 * 1024

/**
 * Streams a file in pieces of at most 64 KiB, waiting for `push` between two.
 * @internal
 */
export const readChunks = async (file: Blob, push: (chunk: Uint8Array) => Promise<void>, signal?: AbortSignal): Promise<void> => {
  signal?.throwIfAborted()
  const reader = file.stream().getReader()
  const cancel = (): void => {
    void reader.cancel().catch(() => null)
  }

  signal?.addEventListener('abort', cancel, { once: true })
  try {
    for (;;) {
      const { done, value } = await reader.read()

      signal?.throwIfAborted()
      if (done) break

      for (let start = 0; start < value.length; start += CHUNK_BYTES) {
        await push(value.subarray(start, start + CHUNK_BYTES))
        signal?.throwIfAborted()
      }
    }
  } catch (error) {
    cancel()
    signal?.throwIfAborted()

    throw error
  } finally {
    signal?.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}
