import type { EarthCamera } from '../EarthCamera.js'
import type { EarthPointerEvent } from '../events.js'

/** Pointer travel, in CSS pixels, under which a press and release is a click rather than a drag (MapLibre's `clickTolerance`). */
const CLICK_TOLERANCE_PIXELS = 3

type PointerEventType = 'click' | 'doubleclick' | 'contextmenu' | 'pointermove' | 'pointerout'

/** Where `listenToPointerEvents` listens, and what it tells the earth. */
export interface PointerEventsOptions {
  element: HTMLElement
  /** The element screen positions are measured from. */
  canvas: HTMLElement
  camera: EarthCamera
  /** The earth's `hasListeners`: nothing is measured for an event nobody listens to. */
  hasListeners: (type: string) => boolean
  dispatch: (event: EarthPointerEvent & { type: PointerEventType }) => void
}

/**
 * Listens to pointer input on an element for the earth's `click`, `doubleclick`, `contextmenu`, `pointermove` and
 * `pointerout` events (`Earth.attachPointerEvents`). Returns a function that stops listening.
 *
 * @internal
 */
export const listenToPointerEvents = ({ element, canvas, camera, hasListeners, dispatch }: PointerEventsOptions): (() => void) => {
  /** Where the primary pointer went down, for telling clicks from drags. */
  let down: { x: number; y: number } | null = null
  const send = (type: PointerEventType, originalEvent: MouseEvent) => {
    // Nothing to measure without a listener (pointermove fires constantly; the rectangle can force a layout).
    if (!hasListeners(type)) return

    const rectangle = canvas.getBoundingClientRect()
    const screen = { xPixels: originalEvent.clientX - rectangle.left, yPixels: originalEvent.clientY - rectangle.top }
    let geographic: EarthPointerEvent['geographic'] | undefined

    dispatch({
      type,
      screen,
      originalEvent,
      get geographic() {
        if (geographic === undefined) geographic = camera.ready ? camera.unproject(screen) : null

        return geographic
      },
    })
  }
  const onPointerDown = (event: PointerEvent) => {
    if (event.isPrimary) down = { x: event.clientX, y: event.clientY }
  }
  const onClick = (event: MouseEvent) => {
    // A drag that ends over the canvas still fires `click`: only a press and release in place counts.
    const moved = down === null ? 0 : Math.hypot(event.clientX - down.x, event.clientY - down.y)

    down = null
    if (moved <= CLICK_TOLERANCE_PIXELS) send('click', event)
  }
  const onDoubleClick = (event: MouseEvent) => send('doubleclick', event)
  const onContextMenu = (event: MouseEvent) => send('contextmenu', event)
  const onPointerMove = (event: PointerEvent) => send('pointermove', event)
  const onPointerLeave = (event: PointerEvent) => send('pointerout', event)

  element.addEventListener('pointerdown', onPointerDown)
  element.addEventListener('pointerleave', onPointerLeave)
  element.addEventListener('click', onClick)
  element.addEventListener('dblclick', onDoubleClick)
  element.addEventListener('contextmenu', onContextMenu)
  element.addEventListener('pointermove', onPointerMove)

  return () => {
    element.removeEventListener('pointerdown', onPointerDown)
    element.removeEventListener('click', onClick)
    element.removeEventListener('dblclick', onDoubleClick)
    element.removeEventListener('contextmenu', onContextMenu)
    element.removeEventListener('pointermove', onPointerMove)
    element.removeEventListener('pointerleave', onPointerLeave)
  }
}
