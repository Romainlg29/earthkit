import { parseCsv, type CsvColumns } from './csv/parseCsv.js'
import { answerFeatureTable, type FeatureTableReply, type FeatureTableRequest } from './features/featureTable.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<FeatureTableRequest<CsvColumns>>) => void
  postMessage(message: FeatureTableReply, transfer: ArrayBuffer[]): void
}
const post = (reply: FeatureTableReply, transfer: ArrayBuffer[]): void => scope.postMessage(reply, transfer)

scope.onmessage = event => void answerFeatureTable(parseCsv, event.data, post)
