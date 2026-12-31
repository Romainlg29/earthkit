/** The shape table worker's protocol: a GeoJSON file's contents in, a table's arrays out. */

import { parseShapeTable, type ShapeTableSource } from './parseShapeTable.js'
import type { ShapePrecision, ShapeTableTransferable } from './types.js'

export interface ShapeTableRequest {
  id: number
  source: ShapeTableSource
  precision: ShapePrecision | undefined
}

/** Exactly one of the table built and the error's message is set; `id` -1 with neither says the worker has loaded. */
export interface ShapeTableResponse {
  id: number
  table: ShapeTableTransferable | undefined
  error: string | undefined
}

/** How the worker sends an answer: its `postMessage`. */
export type ShapeTablePost = (message: ShapeTableResponse, transfer?: Transferable[]) => void

/** The answer posted, refilled for each: `postMessage` copies it before it returns. */
const response: ShapeTableResponse = { id: 0, table: undefined, error: undefined }

/** Builds a request's table and posts it with its buffers transferred, or the error's message. */
export const answerShapeTableRequest = async ({ id, source, precision }: ShapeTableRequest, post: ShapeTablePost): Promise<void> => {
  try {
    const table = await parseShapeTable(source, precision)

    response.id = id
    response.table = table.toTransferable()
    response.error = undefined
    post(response, table.transferables())
  } catch (error) {
    response.id = id
    response.table = undefined
    response.error = error instanceof Error ? error.message : String(error)
    post(response)
  }

  response.table = undefined
}

/** Tells the main thread that the worker has loaded and takes requests. */
export const announceShapeTableWorker = (post: ShapeTablePost): void => {
  response.id = -1
  post(response)
}
