import { messageOf } from './errors.js'
import { RecordSplitter, type RecordBatch } from './splitRecords.js'

// A Blob's stream can hand over megabytes at once.
const CHUNK_BYTES = 64 * 1024

// Only an empty file needs a hint. In particular a zero-feature newline-delimited export must round-trip.
const isEmptySequence = (file: Blob): boolean =>
  /^(?:application\/(?:x-ndjson|ndjson|geo\+json-seq|jsonl))(?:;|$)/i.test(file.type) ||
  ('name' in file && typeof file.name === 'string' && /\.(?:ndjson|ndgeojson|jsonl|geojsonl|geojsonseq)$/i.test(file.name))

const sendAll = async (batches: RecordBatch[], send: (batch: RecordBatch) => Promise<void> | void, signal?: AbortSignal): Promise<void> => {
  for (const batch of batches) {
    await send(batch)
    signal?.throwIfAborted()
  }

  batches.length = 0
}

/**
 * Streams a file through the splitter, waiting for `send` between two batches.
 * @internal
 */
export const splitBlob = async (file: Blob, send: (batch: RecordBatch) => Promise<void> | void, signal?: AbortSignal): Promise<void> => {
  signal?.throwIfAborted()
  const reader = file.stream().getReader()
  const splitter = new RecordSplitter()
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
        splitter.push(value.subarray(start, start + CHUNK_BYTES))
        await sendAll(splitter.batches, send, signal)
      }
    }

    const records = splitter.finish()

    await sendAll(splitter.batches, send, signal)
    if (records === 0 && !isEmptySequence(file)) throw new Error('Choose a file containing a GeoJSON object or newline-delimited records.')
  } catch (error) {
    cancel()
    signal?.throwIfAborted()

    throw error instanceof Error ? error : new Error(messageOf(error))
  } finally {
    signal?.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}
