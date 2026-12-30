import type { TileSplitRequest } from '../../src/tiles/imagery/tileSplitClipping.js'
import { answerTileSplitTask, type TileSplitResponse } from '../../src/tiles/imagery/tileSplitTasks.js'

/**
 * A worker running the split task in this process: messages are structured-cloned with their transfers, as a real worker's
 * are, and answered once `deliver` is called.
 */
export class FakeSplitWorker {
  onmessage: ((event: { data: TileSplitResponse }) => void) | null = null
  onerror: ((event: { message?: string }) => void) | null = null
  onmessageerror: (() => void) | null = null
  readonly inbox: TileSplitRequest[] = []
  terminated = false

  postMessage(request: TileSplitRequest, transfer: ArrayBuffer[]): void {
    this.inbox.push(structuredClone(request, { transfer }))
  }

  /** Answers the oldest request. */
  deliver(): void {
    answerTileSplitTask(this.inbox.shift()!, (response, transfer) => {
      const data = structuredClone(response, { transfer: transfer as ArrayBuffer[] })

      this.onmessage?.({ data })
    })
  }

  terminate(): void {
    this.terminated = true
  }
}
