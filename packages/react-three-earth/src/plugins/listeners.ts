/** Adds a listener to a plugin registry's set and returns the function that removes it. Internal. */
export const addListener = <Listener extends () => void>(listeners: Set<Listener>, listener: Listener): (() => void) => {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

/** Calls a copy of the listeners, so one may unsubscribe during the call. A throw is logged as `<label>: a listener threw.` and does not stop the others. Internal. */
export const notifyListeners = (listeners: Set<() => void>, label: string): void => {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch (error) {
      console.error(`${label}: a listener threw.`, error)
    }
  }
}
