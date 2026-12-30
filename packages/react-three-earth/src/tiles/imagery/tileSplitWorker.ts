// The split worker: cuts terrain tiles into their imagery's virtual children off the main thread.
import { answerTileSplitTask, type TileSplitResponse } from './tileSplitTasks.js'
import type { TileSplitRequest } from './tileSplitClipping.js'

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<TileSplitRequest>) => void) | null
  postMessage(message: TileSplitResponse, transfer?: Transferable[]): void
}
const post = (message: TileSplitResponse, transfer?: Transferable[]): void => {
  if (transfer === undefined) scope.postMessage(message)
  else scope.postMessage(message, transfer)
}

scope.onmessage = ({ data }) => {
  answerTileSplitTask(data, post)
}
