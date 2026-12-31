import { yieldToPage } from './yieldToPage.js'

const PART_CHARACTERS = 32 * 1024

/**
 * Joins pieces of text into a Blob, giving the browser a turn during a long write.
 * @internal
 */
export const writeParts = async (pieces: Iterable<string>, type: string, signal?: AbortSignal): Promise<Blob> => {
  signal?.throwIfAborted()
  const parts: Blob[] = []
  let pending = ''
  let start = performance.now()

  for (const piece of pieces) {
    pending += piece
    if (pending.length < PART_CHARACTERS) continue

    parts.push(new Blob([pending]))
    pending = ''
    if (performance.now() - start >= 3) {
      await yieldToPage()
      signal?.throwIfAborted()
      start = performance.now()
    }
  }

  if (pending.length > 0) parts.push(new Blob([pending]))

  return new Blob(parts, { type })
}
