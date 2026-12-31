import { createFeatureSender, type FeatureReply, type FeatureRequest } from './features/featureSender.js'
import { parseFlatGeobuf, type FlatGeobufColumns } from './fgb/parseFlatGeobuf.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<FeatureRequest<FlatGeobufColumns> | null>) => void
  postMessage(message: FeatureReply, transfer: ArrayBuffer[]): void
}
const receive = createFeatureSender(parseFlatGeobuf, (reply, transfer) => scope.postMessage(reply, transfer))

scope.onmessage = event => receive(event.data)
