import type { EarthPointerEvent, PointerInteractionEvent } from '@earthkit/globe'

import { DrawRendering } from './drawRendering.js'
import type { DrawMode } from './modes/DrawMode.js'
import type { DrawPointerEvent } from './types.js'

/**
 * What `Draw` takes from the page: presses and their release, the keys, the cursor, and the right press a mode swallows.
 *
 * @internal
 */
export abstract class DrawInput extends DrawRendering {
  /** The mode holding the press it took from the camera controls, if any. */
  protected pressMode: DrawMode | null = null
  /** A secondary press the mode took: the context menu it opens is not shown. */
  protected swallowContextMenu = false
  /** When the swallowing of a taken right press's release and context menu ends, if they never come. */
  protected swallowContextMenuUntil = 0
  protected cursor: string | null = null
  protected doubleClickZoomRelease: (() => void) | null = null

  /** Ends the press a mode took, telling it (`pointerCancel`). Its remaining moves and release go nowhere. */
  protected cancelPress(): void {
    const mode = this.pressMode

    this.pressMode = null
    mode?.pointerCancel()
  }

  protected exitMode(): void {
    this.cancelPress()
    this.mode.exit()
    this.doubleClickZoomRelease?.()
    this.doubleClickZoomRelease = null
    this.applyCursor(null)
  }

  protected applyCursor(cursor: string | null): void {
    const element = this.earth?.pointerEventsElement

    if (element === null || element === undefined) {
      this.cursor = cursor

      return
    }

    // Only undo a cursor this Draw set, so another tool's (or the layer events') stays.
    if (cursor === null) {
      if (this.cursor !== null && element.style.cursor === this.cursor) element.style.cursor = ''
    } else element.style.cursor = cursor

    this.cursor = cursor
  }

  protected onKeyDown = (event: KeyboardEvent): void => {
    const element = this.earth?.pointerEventsElement

    if (element === null || element === undefined || event.defaultPrevented) return

    const active = element.ownerDocument.activeElement

    if (active === null || !(active === element || element.contains(active))) return

    if (this.mode.keyDown(event)) event.preventDefault()
  }

  /** A right press on the map goes to the mode first (it cancels a keyboard move); taken, the camera never sees it. */
  protected onSecondaryPress = (event: PointerEvent): void => {
    // Any new press ends the swallowing of an earlier one's release and menu (which may never have come).
    this.swallowContextMenu = false
    const element = this.earth?.pointerEventsElement

    if (event.button !== 2 || element === null || element === undefined || !(event.target instanceof Node) || !element.contains(event.target)) return

    if (!this.mode.secondaryPress()) return

    // Its release and its context menu are the mode's too: the camera, the earth's events and the browser never see them.
    this.swallowContextMenu = true
    this.swallowContextMenuUntil = performance.now() + 1000
    event.stopPropagation()
    event.preventDefault()
  }

  protected onSecondaryRelease = (event: PointerEvent): void => {
    if (!this.swallowContextMenu || event.button !== 2) return

    if (performance.now() > this.swallowContextMenuUntil) {
      this.swallowContextMenu = false

      return
    }

    event.stopPropagation()
    event.preventDefault()
  }

  protected onContextMenu = (event: MouseEvent): void => {
    if (!this.swallowContextMenu) return

    this.swallowContextMenu = false
    if (performance.now() > this.swallowContextMenuUntil) return

    event.stopPropagation()
    event.preventDefault()
  }

  protected onFocusLost = (): void => this.mode.focusLost()

  /** Focus leaving the map for something outside it. */
  protected onFocusOut = (event: FocusEvent): void => {
    const element = this.earth?.pointerEventsElement

    if (element === null || element === undefined || !(event.target instanceof Node) || !element.contains(event.target)) return

    if (event.relatedTarget instanceof Node && element.contains(event.relatedTarget)) return

    this.mode.focusLost()
  }

  protected fromEarthEvent(event: EarthPointerEvent): DrawPointerEvent {
    return {
      screen: event.screen,
      get geographic() {
        return event.geographic
      },
      pointerType: (event.originalEvent as PointerEvent).pointerType ?? 'mouse',
      originalEvent: event.originalEvent,
    }
  }

  protected fromInteraction(event: PointerInteractionEvent): DrawPointerEvent {
    return {
      screen: event.screen,
      get geographic() {
        return event.geographic
      },
      pointerType: event.pointerType,
      originalEvent: event.originalEvent,
    }
  }
}
