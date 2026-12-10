import type { Earth } from '../core/Earth.js'

/**
 * Which earths a `<Earth>` inside a canvas is connected to, and which of those their provider wants disposed. R3F
 * unmounts a canvas after the provider that wraps it, so disposing at the provider's unmount would run before the
 * layers inside the canvas release themselves (and dispose what they own a second time).
 */
const connected = new WeakSet<Earth>()
const disposeWhenDisconnected = new WeakSet<Earth>()

/** Called by `<Earth>` when it connects the instance to its canvas. */
export function markConnected(earth: Earth): void {
  connected.add(earth)
}

/** Called by `<Earth>` as it leaves the canvas: a disposal the provider asked for meanwhile happens once the commit's cleanups are done. */
export function markDisconnected(earth: Earth): void {
  connected.delete(earth)
  queueMicrotask(() => {
    if (disposeWhenDisconnected.delete(earth)) earth.dispose()
  })
}

/** The provider's disposal: now, or when `<Earth>` has left the canvas if it is still in it. */
export function disposeEarth(earth: Earth): void {
  if (connected.has(earth)) disposeWhenDisconnected.add(earth)
  else earth.dispose()
}
