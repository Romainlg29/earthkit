import { answerFeatureTable, type FeatureTableReply, type FeatureTableRequest } from './features/featureTable.js'
import { parseFlatGeobuf, type FlatGeobufColumns } from './fgb/parseFlatGeobuf.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<FeatureTableRequest<FlatGeobufColumns>>) => void
  postMessage(message: FeatureTableReply, transfer: ArrayBuffer[]): void
}
const post = (reply: FeatureTableReply, transfer: ArrayBuffer[]): void => scope.postMessage(reply, transfer)

scope.onmessage = event => void answerFeatureTable(parseFlatGeobuf, event.data, post)
