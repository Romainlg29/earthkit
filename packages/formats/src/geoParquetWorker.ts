import { createFeatureSender, type FeatureReply, type FeatureRequest, type ProjectReply } from './features/featureSender.js'
import { parseGeoParquet, type GeoParquetOptions } from './parquet/parseGeoParquet.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<FeatureRequest<GeoParquetOptions> | ProjectReply | null>) => void
  postMessage(message: FeatureReply, transfer: ArrayBuffer[]): void
}
const receive = createFeatureSender(parseGeoParquet, (reply, transfer) => scope.postMessage(reply, transfer))

scope.onmessage = event => receive(event.data)
