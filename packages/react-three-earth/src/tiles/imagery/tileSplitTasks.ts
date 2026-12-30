// The split worker's protocol: a tile's meshes and planes in, its children's geometry out (`tileSplitClipping.ts`).
import { clipSplitRequest, type ClippedSplit, type TileSplitRequest } from './tileSplitClipping.js'

/** The worker's answer: exactly one of the children's geometry and the error's message is set. */
export interface TileSplitResponse {
  id: number
  split: ClippedSplit | undefined
  error: string | undefined
}

/** How the worker sends an answer: its `postMessage`. */
export type TileSplitPost = (message: TileSplitResponse, transfer?: Transferable[]) => void

/** The buffers to transfer with an answer, refilled for each: `postMessage` reads it before it returns. */
const transfer: ArrayBuffer[] = []

/** The answer posted, refilled for each: `postMessage` copies it before it returns. */
const response: TileSplitResponse = { id: 0, split: undefined, error: undefined }

/** Lists the split's arrays in `transfer`, to transfer instead of copy: each has a buffer of its own. */
const listTransferables = (split: ClippedSplit): ArrayBuffer[] => {
  let count = 0

  transfer.length = 0

  for (let index = 0; index < split.indices.length; index++) transfer[count++] = split.indices[index]!.buffer as ArrayBuffer

  for (let index = 0; index < split.attributes.length; index++) transfer[count++] = split.attributes[index]!.buffer as ArrayBuffer

  transfer[count++] = split.regions.buffer as ArrayBuffer
  transfer[count] = split.boxes.buffer as ArrayBuffer

  return transfer
}

/** Clips a request's tile and posts its children's geometry with their buffers transferred, or the error's message. */
export const answerTileSplitTask = (request: TileSplitRequest, post: TileSplitPost): void => {
  let split: ClippedSplit | undefined
  let error: string | undefined

  try {
    split = clipSplitRequest(request)
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught)
  }

  response.id = request.id
  response.split = split
  response.error = error
  if (split === undefined) post(response)
  else post(response, listTransferables(split))

  response.split = undefined
}
