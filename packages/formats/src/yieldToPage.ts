/** @internal */
export const yieldToPage = (): Promise<void> =>
  new Promise(resolve => {
    // MessageChannel yields to a browser task without a nested timeout's minimum delay.
    const { port1, port2 } = new MessageChannel()

    port1.onmessage = () => {
      port1.close()
      port2.close()
      resolve()
    }
    port2.postMessage(null)
  })
