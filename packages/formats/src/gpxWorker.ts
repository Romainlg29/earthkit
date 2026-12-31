import { createFeatureSender, type FeatureReply, type FeatureRequest } from './features/featureSender.js'
import { parseGpx, type GpxHeights } from './gpx/parseGpx.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<FeatureRequest<GpxHeights> | null>) => void
  postMessage(message: FeatureReply, transfer: ArrayBuffer[]): void
}
const receive = createFeatureSender(parseGpx, (reply, transfer) => scope.postMessage(reply, transfer))

scope.onmessage = event => receive(event.data)
