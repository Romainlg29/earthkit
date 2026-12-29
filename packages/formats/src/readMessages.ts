import { sendLargeMessage, type Fragment } from './largeMessage.js'
import { parseGeoJson, type ReadSummary } from './parseGeoJson.js'
import type { GeoJsonFeature } from './validate.js'

/** @internal */
export type Reply = { kind: 'features'; features: GeoJsonFeature[] } | { kind: 'done'; summary: ReadSummary } | { kind: 'error'; message: string }

/** @internal */
export type WorkerReply = Reply | Fragment

/** @internal */
export const createReader = (post: (message: WorkerReply) => void): ((file: Blob | null) => void) => {
  let acknowledge: (() => void) | undefined
  // One piece in flight. Its acknowledgement starts another task and bounds the browser's message queue.
  const send = (piece: WorkerReply): Promise<void> =>
    new Promise(resolve => {
      acknowledge = resolve
      post(piece)
    })
  const read = async (file: Blob): Promise<void> => {
    const summary = await parseGeoJson(file, ({ features, large }) => {
      if (features.length === 0) return

      const message: Reply = { kind: 'features', features }

      return large ? sendLargeMessage(message, send) : send(message)
    })
    const done: Reply = { kind: 'done', summary }

    if (summary.large) await sendLargeMessage(done, fragment => (fragment.last ? post(fragment) : send(fragment)))
    else post(done)
  }

  return file => {
    if (file === null) {
      acknowledge?.()
      acknowledge = undefined
    } else {
      void read(file).catch((error: unknown) => {
        const message = error instanceof Error ? error.message.slice(0, 640) : 'Could not read the file. Check that the Blob is readable.'

        post({ kind: 'error', message })
      })
    }
  }
}
