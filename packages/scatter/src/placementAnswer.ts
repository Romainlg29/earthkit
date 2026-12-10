import { placementTransferables, type PlacementRequest, type PlacementResponse } from './placementMessages.js'
import { runPlacement } from './placementTask.js'

/** How the answer is sent: a worker's `postMessage`. */
export type PlacementPost = (message: PlacementResponse, transfer?: Transferable[]) => void

/**
 * Internal: places a request's tile and posts the result with its buffers transferred, or the error's message.
 * @internal
 */
export const answerPlacement = (request: PlacementRequest, post: PlacementPost): void => {
  try {
    const result = runPlacement(request)

    post({ id: request.id, result }, placementTransferables(result))
  } catch (error) {
    post({ id: request.id, error: error instanceof Error ? error.message : String(error) })
  }
}
