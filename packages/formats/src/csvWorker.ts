import { parseCsv, type CsvColumns } from './csv/parseCsv.js'
import { createFeatureSender, type FeatureReply, type FeatureRequest } from './features/featureSender.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<FeatureRequest<CsvColumns> | null>) => void
  postMessage(message: FeatureReply, transfer: ArrayBuffer[]): void
}
const receive = createFeatureSender(parseCsv, (reply, transfer) => scope.postMessage(reply, transfer))

scope.onmessage = event => receive(event.data)
