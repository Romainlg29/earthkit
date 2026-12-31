import { messageOf } from './errors.js'
import { readChunks } from './features/readChunks.js'
import { RecordSplitter, type RecordBatch } from './splitRecords.js'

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
  const splitter = new RecordSplitter()

  try {
    await readChunks(
      file,
      chunk => {
        splitter.push(chunk)

        return sendAll(splitter.batches, send, signal)
      },
      signal,
    )

    const records = splitter.finish()

    await sendAll(splitter.batches, send, signal)
    if (records === 0 && !isEmptySequence(file)) throw new Error('Choose a file containing a GeoJSON object or newline-delimited records.')
  } catch (error) {
    signal?.throwIfAborted()

    throw error instanceof Error ? error : new Error(messageOf(error))
  }
}
