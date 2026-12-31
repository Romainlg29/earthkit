import { answerFeatureTable, type FeatureTableReply, type FeatureTableRequest } from './features/featureTable.js'
import { parseKml, type KmlReading } from './kml/parseKml.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<FeatureTableRequest<KmlReading>>) => void
  postMessage(message: FeatureTableReply, transfer: ArrayBuffer[]): void
}
const post = (reply: FeatureTableReply, transfer: ArrayBuffer[]): void => scope.postMessage(reply, transfer)

scope.onmessage = event => void answerFeatureTable(parseKml, event.data, post)
