// The shape table worker: parses GeoJSON files and builds their tables off the main thread.
import { announceShapeTableWorker, answerShapeTableRequest, type ShapeTablePost, type ShapeTableRequest } from './shapeTableTasks.js'

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ShapeTableRequest>) => void) | null
  postMessage: ShapeTablePost
}
const post: ShapeTablePost = (message, transfer) => {
  if (transfer === undefined) scope.postMessage(message)
  else scope.postMessage(message, transfer)
}

scope.onmessage = ({ data }) => {
  void answerShapeTableRequest(data, post)
}

// Requests wait for this: a worker that cannot load has then been given nothing, so nothing is lost with it.
announceShapeTableWorker(post)
