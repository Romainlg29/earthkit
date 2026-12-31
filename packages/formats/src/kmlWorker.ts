import { createFeatureSender, type FeatureReply, type FeatureRequest } from './features/featureSender.js'
import { parseKml, type KmlReading } from './kml/parseKml.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<FeatureRequest<KmlReading> | null>) => void
  postMessage(message: FeatureReply, transfer: ArrayBuffer[]): void
}
const receive = createFeatureSender(parseKml, (reply, transfer) => scope.postMessage(reply, transfer))

scope.onmessage = event => receive(event.data)
