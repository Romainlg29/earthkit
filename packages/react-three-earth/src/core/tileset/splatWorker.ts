// The splat worker: decodes Gaussian splats off the main thread (a tile holds hundreds of thousands).
import { answerSplatRequest, type SplatRequest, type SplatResponse } from './decodeSpz.js'

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SplatRequest>) => void) | null
  postMessage(message: SplatResponse, transfer: Transferable[]): void
}
const post = (message: SplatResponse, transfer: Transferable[]): void => scope.postMessage(message, transfer)

scope.onmessage = ({ data }) => {
  void answerSplatRequest(data, post)
}
