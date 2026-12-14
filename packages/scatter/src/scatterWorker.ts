// The scatter worker: places a terrain tile's objects off the main thread and transfers them back.
import { answerPlacement } from './placementAnswer.js'
import type { PlacementRequest, PlacementResponse } from './placementTask.js'

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<PlacementRequest>) => void) | null
  postMessage(message: PlacementResponse, transfer?: Transferable[]): void
}
const post = (message: PlacementResponse, transfer?: Transferable[]): void => {
  if (transfer === undefined) scope.postMessage(message)
  else scope.postMessage(message, transfer)
}

scope.onmessage = ({ data }) => {
  answerPlacement(data, post)
}
