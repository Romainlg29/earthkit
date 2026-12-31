import type { ProjectReply } from './features/featureSender.js'
import { createTableSender, type FeatureTableReply, type FeatureTableRequest } from './features/featureTable.js'
import { parseShapefile, type ShapefileOptions } from './shp/parseShapefile.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<FeatureTableRequest<ShapefileOptions, Blob | readonly File[]> | ProjectReply>) => void
  postMessage(message: FeatureTableReply, transfer: ArrayBuffer[]): void
}
const receive = createTableSender(parseShapefile, (reply, transfer) => scope.postMessage(reply, transfer))

scope.onmessage = event => receive(event.data)
