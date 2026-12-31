import { answerTableRequest, type TableReply, type TableRequest } from './buildTable.js'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<TableRequest>) => void
  postMessage(message: TableReply, transfer: ArrayBuffer[]): void
}
const post = (reply: TableReply, transfer: ArrayBuffer[]): void => scope.postMessage(reply, transfer)

scope.onmessage = event => void answerTableRequest(event.data, post)
