// The scatter worker: places a terrain tile's objects off the main thread and transfers them back.
import { placementTransferables, runPlacement, type PlacementRequest, type PlacementResponse } from './placementTask.js'

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<PlacementRequest>) => void) | null
  postMessage(message: PlacementResponse, transfer?: Transferable[]): void
}

scope.onmessage = ({ data }) => {
  try {
    const result = runPlacement(data)

    scope.postMessage({ id: data.id, result }, placementTransferables(result))
  } catch (error) {
    scope.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) })
  }
}
