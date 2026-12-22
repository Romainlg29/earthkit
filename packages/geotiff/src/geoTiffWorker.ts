// The GeoTIFF worker: downloads, decodes and reprojects a file's tiles off the main thread.
import { createRequestAnswerer } from './answerRequests.js'
import type { ReaderRequest, ReaderResponse } from './readerMessages.js'

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ReaderRequest>) => void) | null
  postMessage(message: ReaderResponse, transfer: Transferable[]): void
}
const NOTHING: Transferable[] = []
const answer = createRequestAnswerer((response, transfer) => scope.postMessage(response, transfer ?? NOTHING))

scope.onmessage = ({ data }) => answer(data)
