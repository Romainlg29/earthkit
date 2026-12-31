import { RecordReader } from './RecordReader.js'
import { splitBlob } from './splitBlob.js'
import { yieldToPage } from './yieldToPage.js'

/** Work on the page before the browser gets a turn. */
const BUDGET_MILLISECONDS = 4

/**
 * Reads a whole file on this thread, with pauses.
 * @internal
 */
export const readOnPage = async (file: Blob, signal?: AbortSignal): Promise<RecordReader> => {
  const reader = new RecordReader()
  let start = performance.now()

  await splitBlob(
    file,
    async batch => {
      reader.read(batch)
      if (performance.now() - start < BUDGET_MILLISECONDS) return

      await yieldToPage()
      start = performance.now()
    },
    signal,
  )

  return reader
}
