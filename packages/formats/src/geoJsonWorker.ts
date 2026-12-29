import { createReader, type WorkerReply } from './readMessages.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<Blob | null>) => void
  postMessage(message: WorkerReply): void
}
const receive = createReader(message => scope.postMessage(message))

scope.onmessage = event => receive(event.data)
