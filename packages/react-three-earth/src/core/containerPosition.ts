const POSITIONED_ATTRIBUTE = 'data-earthkit-positioned'
const holders = new WeakMap<HTMLElement, number>()

/**
 * Makes a static container `position: relative`, so overlays (anchored elements, controls) can be placed in it
 * absolutely. Counted: the container gets its position back when the last holder lets go with
 * `releaseContainerPosition`. A container positioned by the app is left as it is.
 *
 * @example
 * ```ts
 * import { holdContainerPosition, releaseContainerPosition } from '@earthkit/globe'
 *
 * declare const container: HTMLElement
 *
 * holdContainerPosition(container)
 * // Later
 * releaseContainerPosition(container)
 * ```
 */
export const holdContainerPosition = (container: HTMLElement): void => {
  const count = holders.get(container) ?? 0
  const position = count === 0 ? container.ownerDocument.defaultView?.getComputedStyle(container).position : undefined

  // A detached container computes '' in browsers: its style is unknown, so it is left alone. Some DOM
  // implementations report an attached, unset position as '' too.
  if (position === 'static' || (position === '' && container.isConnected)) {
    container.style.position = 'relative'
    container.setAttribute(POSITIONED_ATTRIBUTE, '')
  }

  holders.set(container, count + 1)
}

/**
 * Lets go of a position held with `holdContainerPosition`.
 *
 * @example
 * ```ts
 * import { holdContainerPosition, releaseContainerPosition } from '@earthkit/globe'
 *
 * declare const container: HTMLElement
 *
 * holdContainerPosition(container)
 * releaseContainerPosition(container) // the container's own position comes back
 * ```
 */
export const releaseContainerPosition = (container: HTMLElement): void => {
  const count = (holders.get(container) ?? 1) - 1

  if (count > 0) {
    holders.set(container, count)

    return
  }

  holders.delete(container)
  if (container.hasAttribute(POSITIONED_ATTRIBUTE)) {
    container.removeAttribute(POSITIONED_ATTRIBUTE)
    container.style.position = ''
  }
}
