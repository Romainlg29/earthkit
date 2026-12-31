import { messageOf } from './errors.js'
import { splitBlob } from './splitBlob.js'
import type { RecordBatch } from './splitRecords.js'

/** Exactly one is set; both undefined says the file has ended.
 * @internal */
export interface SplitReply {
  batch?: RecordBatch
  error?: string
}

/** Batches the page has not read yet: enough to keep both threads busy, few enough to bound the memory. */
const MOST_IN_FLIGHT = 4

/**
 * The worker's side of a read. It takes the file, then null for each batch the page has read.
 * @internal
 */
export const createBatchSender = (post: (reply: SplitReply, transfer: ArrayBuffer[]) => void): ((message: Blob | null) => void) => {
  let inFlight = 0
  let resume: (() => void) | undefined

  const send = (batch: RecordBatch): Promise<void> | undefined => {
    inFlight++
    post({ batch }, [batch.bytes.buffer, batch.items.buffer])

    if (inFlight < MOST_IN_FLIGHT) return undefined

    return new Promise(resolve => {
      resume = resolve
    })
  }

  const start = async (file: Blob): Promise<void> => {
    try {
      await splitBlob(file, send)
      post({}, [])
    } catch (error) {
      post({ error: messageOf(error) }, [])
    }
  }

  return message => {
    if (message === null) {
      inFlight--
      resume?.()
      resume = undefined
    } else void start(message)
  }
}
