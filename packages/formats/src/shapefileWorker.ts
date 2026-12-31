import { createFeatureSender, type FeatureReply, type FeatureRequest, type ProjectReply } from './features/featureSender.js'
import { parseShapefile, type ShapefileOptions } from './shp/parseShapefile.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<FeatureRequest<ShapefileOptions, Blob | readonly File[]> | ProjectReply | null>) => void
  postMessage(message: FeatureReply, transfer: ArrayBuffer[]): void
}
const receive = createFeatureSender(parseShapefile, (reply, transfer) => scope.postMessage(reply, transfer))

scope.onmessage = event => receive(event.data)
