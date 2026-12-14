import type { Earth, EarthPointerEvent, PointerInteractionEvent } from '@earthkit/globe'
import type { PluginContext } from '@earthkit/globe/plugin'

import type { DrawMode } from './modes/DrawMode.js'
import type { DrawPointerEvent } from './types.js'

/**
 * What `Draw` takes from the page: presses and their release, the keys, the cursor, and the right press a mode swallows.
 *
 * @internal
 */
export class DrawInput {
  /** The mode holding the press it took from the camera controls, if any. */
  pressMode: DrawMode | null = null
  /** A secondary press the mode took: the context menu it opens is not shown. */
  swallowContextMenu = false
  /** When the swallowing of a taken right press's release and context menu ends, if they never come. */
  swallowContextMenuUntil = 0
  cursor: string | null = null
  doubleClickZoomRelease: (() => void) | null = null

  constructor(
    /** The `Draw`'s active mode, and its earth once installed. */
    protected readonly modeOf: () => DrawMode,
    protected readonly earthOf: () => Earth | null,
  ) {}

  /** Ends the press a mode took, telling it (`pointerCancel`). Its remaining moves and release go nowhere. */
  cancelPress(): void {
    const mode = this.pressMode

    this.pressMode = null
    mode?.pointerCancel()
  }

  exitMode(): void {
    this.cancelPress()
    this.modeOf().exit()
    this.doubleClickZoomRelease?.()
    this.doubleClickZoomRelease = null
    this.applyCursor(null)
  }

  applyCursor(cursor: string | null): void {
    const element = this.earthOf()?.pointerEventsElement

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

  onKeyDown = (event: KeyboardEvent): void => {
    const element = this.earthOf()?.pointerEventsElement

    if (element === null || element === undefined || event.defaultPrevented) return

    const active = element.ownerDocument.activeElement

    if (active === null || !(active === element || element.contains(active))) return

    if (this.modeOf().keyDown(event)) event.preventDefault()
  }

  /** A right press on the map goes to the mode first (it cancels a keyboard move); taken, the camera never sees it. */
  onSecondaryPress = (event: PointerEvent): void => {
    // Any new press ends the swallowing of an earlier one's release and menu (which may never have come).
    this.swallowContextMenu = false
    const element = this.earthOf()?.pointerEventsElement

    if (event.button !== 2 || element === null || element === undefined || !(event.target instanceof Node) || !element.contains(event.target)) return

    if (!this.modeOf().secondaryPress()) return

    // Its release and its context menu are the mode's too: the camera, the earth's events and the browser never see them.
    this.swallowContextMenu = true
    this.swallowContextMenuUntil = performance.now() + 1000
    event.stopPropagation()
    event.preventDefault()
  }

  onSecondaryRelease = (event: PointerEvent): void => {
    if (!this.swallowContextMenu || event.button !== 2) return

    if (performance.now() > this.swallowContextMenuUntil) {
      this.swallowContextMenu = false

      return
    }

    event.stopPropagation()
    event.preventDefault()
  }

  onContextMenu = (event: MouseEvent): void => {
    if (!this.swallowContextMenu) return

    this.swallowContextMenu = false
    if (performance.now() > this.swallowContextMenuUntil) return

    event.stopPropagation()
    event.preventDefault()
  }

  onFocusLost = (): void => this.modeOf().focusLost()

  /** Focus leaving the map for something outside it. */
  onFocusOut = (event: FocusEvent): void => {
    const element = this.earthOf()?.pointerEventsElement

    if (element === null || element === undefined || !(event.target instanceof Node) || !element.contains(event.target)) return

    if (event.relatedTarget instanceof Node && element.contains(event.relatedTarget)) return

    this.modeOf().focusLost()
  }

  fromEarthEvent(event: EarthPointerEvent): DrawPointerEvent {
    return {
      screen: event.screen,
      get geographic() {
        return event.geographic
      },
      pointerType: (event.originalEvent as PointerEvent).pointerType ?? 'mouse',
      originalEvent: event.originalEvent,
    }
  }

  fromInteraction(event: PointerInteractionEvent): DrawPointerEvent {
    return {
      screen: event.screen,
      get geographic() {
        return event.geographic
      },
      pointerType: event.pointerType,
      originalEvent: event.originalEvent,
    }
  }

  /** Takes the presses, taps and mouse moves on the map, and the keys and right presses with `keyboard`. */
  install(context: PluginContext, keyboard: boolean): void {
    this.installPointerEvents(context)
    if (keyboard && typeof window !== 'undefined') this.installKeyboard(context)
  }

  installPointerEvents(context: PluginContext): void {
    // A press goes to the mode that took it until it ends: a mode switched to mid-press never sees it.
    context.addPointerInteraction({
      pointerDown: event => {
        const taken = this.modeOf().pointerDown(this.fromInteraction(event))

        if (taken) this.pressMode = this.modeOf()

        return taken
      },
      pointerMove: event => this.pressMode?.pointerMove(this.fromInteraction(event)),
      pointerUp: event => {
        const mode = this.pressMode

        this.pressMode = null
        mode?.pointerUp(this.fromInteraction(event))
      },
      pointerCancel: () => this.cancelPress(),
    })
    context.addEventListener('click', event => this.modeOf().click(this.fromEarthEvent(event)))
    context.addEventListener('doubleclick', event => this.modeOf().doubleClick(this.fromEarthEvent(event)))
    context.addEventListener('pointermove', event => {
      if ((event.originalEvent as PointerEvent).pointerType !== 'touch' && (event.originalEvent as PointerEvent).buttons === 0) {
        this.modeOf().hover(this.fromEarthEvent(event))
      }
    })
  }

  installKeyboard(context: PluginContext): void {
    window.addEventListener('keydown', this.onKeyDown)
    // Captured on the window, before the camera controls see a right press.
    window.addEventListener('pointerdown', this.onSecondaryPress, true)
    window.addEventListener('pointerup', this.onSecondaryRelease, true)
    window.addEventListener('contextmenu', this.onContextMenu, true)
    window.addEventListener('blur', this.onFocusLost)
    window.addEventListener('focusout', this.onFocusOut, true)
    context.onDispose(() => {
      window.removeEventListener('keydown', this.onKeyDown)
      window.removeEventListener('pointerdown', this.onSecondaryPress, true)
      window.removeEventListener('pointerup', this.onSecondaryRelease, true)
      window.removeEventListener('contextmenu', this.onContextMenu, true)
      window.removeEventListener('blur', this.onFocusLost)
      window.removeEventListener('focusout', this.onFocusOut, true)
    })
  }
}
