import { createBatchSender, type SplitReply } from './batchSender.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<Blob | null>) => void
  postMessage(message: SplitReply, transfer: ArrayBuffer[]): void
}
const receive = createBatchSender((reply, transfer) => scope.postMessage(reply, transfer))

scope.onmessage = event => receive(event.data)
