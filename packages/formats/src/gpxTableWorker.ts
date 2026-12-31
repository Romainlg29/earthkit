import { answerFeatureTable, type FeatureTableReply, type FeatureTableRequest } from './features/featureTable.js'
import { parseGpx, type GpxHeights } from './gpx/parseGpx.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<FeatureTableRequest<GpxHeights>>) => void
  postMessage(message: FeatureTableReply, transfer: ArrayBuffer[]): void
}
const post = (reply: FeatureTableReply, transfer: ArrayBuffer[]): void => scope.postMessage(reply, transfer)

scope.onmessage = event => void answerFeatureTable(parseGpx, event.data, post)
