// The terrain worker: decodes raster-dem tiles and builds their meshes off the main thread.
import { answerDemTask, type DemTaskRequest, type DemTaskResponse } from './demTasks.js'

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<DemTaskRequest>) => void) | null
  postMessage(message: DemTaskResponse, transfer?: Transferable[]): void
}
const post = (message: DemTaskResponse, transfer?: Transferable[]): void => {
  if (transfer === undefined) scope.postMessage(message)
  else scope.postMessage(message, transfer)
}

scope.onmessage = ({ data }) => {
  void answerDemTask(data, post)
}
