// A worker in this thread, with what it sends copied as a real one would
export const fakeWorker =
  <Request>(start: (post: (reply: unknown) => void) => (message: Request) => void) =>
  (): Worker => {
    const worker = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage: (message: Request) => queueMicrotask(() => receive(structuredClone(message))),
      terminate: () => null,
    }
    const receive = start(reply => queueMicrotask(() => worker.onmessage?.({ data: structuredClone(reply) })))

    return worker as unknown as Worker
  }
