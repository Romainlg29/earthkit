/** The listeners of a plugin registry: add one, get its unsubscribe, and call them all without one failure stopping the rest. Internal. */
export class ListenerSet<Listener extends () => void = () => void> {
  protected readonly listeners = new Set<Listener>()

  /** Adds a listener and returns the function that removes it. */
  add(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Calls a copy of the listeners, so one may unsubscribe during the call. A throw is logged as `<label>: a listener threw.` and does not stop the others. */
  notify(label: string): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch (error) {
        console.error(`${label}: a listener threw.`, error)
      }
    }
  }
}
