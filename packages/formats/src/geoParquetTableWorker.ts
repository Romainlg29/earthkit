import type { ProjectReply } from './features/featureSender.js'
import { createTableSender, type FeatureTableReply, type FeatureTableRequest } from './features/featureTable.js'
import { parseGeoParquet, type GeoParquetOptions } from './parquet/parseGeoParquet.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<FeatureTableRequest<GeoParquetOptions> | ProjectReply>) => void
  postMessage(message: FeatureTableReply, transfer: ArrayBuffer[]): void
}
const receive = createTableSender(parseGeoParquet, (reply, transfer) => scope.postMessage(reply, transfer))

scope.onmessage = event => receive(event.data)
