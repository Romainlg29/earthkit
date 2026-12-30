import { announceShapeTableWorker, answerShapeTableRequest, type ShapeTableRequest, type ShapeTableResponse } from '../../src/vector/shapes/shapeTableTasks.js'

/** The shape table worker in this thread: messages are cloned and transferred as between threads. */
export class FakeShapeTableWorker {
  onmessage: ((event: { data: ShapeTableResponse }) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null
  onmessageerror: (() => void) | null = null
  isTerminated = false
  readonly requests: ShapeTableRequest[] = []
  /** While true, requests are received but not answered until `release`. */
  isHeld = false

  constructor(isLoading = true) {
    if (isLoading) setTimeout(() => announceShapeTableWorker(this.answer), 0)
  }

  postMessage(message: ShapeTableRequest, transfer: Transferable[]): void {
    const request = structuredClone(message, { transfer })

    this.requests.push(request)
    if (!this.isHeld) this.run(request)
  }

  release(): void {
    this.isHeld = false
    for (const request of this.requests) this.run(request)
  }

  terminate(): void {
    this.isTerminated = true
  }

  protected run(request: ShapeTableRequest): void {
    setTimeout(() => {
      if (!this.isTerminated) void answerShapeTableRequest(request, this.answer)
    }, 0)
  }

  protected readonly answer = (message: ShapeTableResponse, transfer: Transferable[] = []): void => {
    const data = structuredClone(message, { transfer })

    if (!this.isTerminated) this.onmessage?.({ data })
  }
}
