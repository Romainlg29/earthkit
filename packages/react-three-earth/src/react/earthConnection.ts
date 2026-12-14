import type { Earth } from '../core/Earth.js'

/**
 * How many `<Earth>`s inside canvases are connected to each earth, and which of those their provider wants disposed.
 * R3F unmounts a canvas after the provider that wraps it, so disposing at the provider's unmount would run before the
 * layers inside the canvas release themselves (and dispose what they own a second time).
 */
const connections = new WeakMap<Earth, number>()
const disposeWhenDisconnected = new WeakSet<Earth>()

/** Called by `<Earth>` when it connects the instance to its canvas. */
export const markConnected = (earth: Earth): void => {
  const count = (connections.get(earth) ?? 0) + 1

  connections.set(earth, count)
  if (count > 1) {
    console.warn(
      '<Earth>: a second <Earth> is connected to the same <EarthProvider>. One provider serves one canvas: give each <Canvas> its own <EarthProvider>.',
    )
  }
}

/** Called by `<Earth>` as it leaves the canvas: a disposal the provider asked for meanwhile happens once the commit's cleanups are done. */
export const markDisconnected = (earth: Earth): void => {
  connections.set(earth, Math.max(0, (connections.get(earth) ?? 0) - 1))
  queueMicrotask(() => {
    // Not when it connected again in the same commit (StrictMode, a new renderer)
    if (!isConnected(earth) && disposeWhenDisconnected.delete(earth)) earth.dispose()
  })
}

const isConnected = (earth: Earth): boolean => (connections.get(earth) ?? 0) > 0

/** The provider's disposal: now, or when `<Earth>` has left the canvas if it is still in it. */
export const disposeEarth = (earth: Earth): void => {
  if (isConnected(earth)) disposeWhenDisconnected.add(earth)
  else earth.dispose()
}
