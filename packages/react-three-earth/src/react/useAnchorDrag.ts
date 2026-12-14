import { use, useLayoutEffect, useRef, useState, type RefObject } from 'react'

import { CLICK_TOLERANCE_PIXELS } from '../core/anchorLayout.js'
import type { ScreenPosition } from '../core/projection.js'
import { AnchorContext, type AnchorPlacement } from './anchorContext.js'
import { useControlsContainer } from './controls.js'
import { useEarth } from './context.js'

/** The parts of a DOM `PointerEvent` or a three.js pointer event that dragging reads. */
export interface AnchorPointerEvent {
  button?: number
  clientX: number
  clientY: number
  pointerId: number
  stopPropagation(): void
  preventDefault?(): void
  /** The element (or three.js object) the pointer is captured on while dragging. */
  currentTarget?: unknown
  target?: unknown
  nativeEvent?: { stopImmediatePropagation(): void }
}

/**
 * What `useAnchorDrag` reports while the user drags: the start, each move and the drop.
 */
export interface UseAnchorDragOptions {
  /** The user started dragging: the anchor's longitude and latitude. Its height is yours to keep (an `<AnchorHtml>` without one follows the terrain). */
  onDragStart?: (position: [longitudeDegrees: number, latitudeDegrees: number]) => void
  /** The anchor moved under the pointer: fires on every pointer move while dragging. */
  onDrag?: (position: [longitudeDegrees: number, latitudeDegrees: number]) => void
  /**
   * The user let go: the anchor's new place. Store it in your state and pass it as `position`: the anchor stays where
   * it was dropped, but jumps back to its `position` the next time that changes.
   */
  onDragEnd?: (position: [longitudeDegrees: number, latitudeDegrees: number]) => void
  /** Turns dragging off without unmounting the handlers. Default: false. */
  disabled?: boolean
}

/** What to spread on the element or mesh the user grabs. */
export interface AnchorDragHandlers {
  onPointerDown: (event: AnchorPointerEvent) => void
  onPointerMove: (event: AnchorPointerEvent) => void
  onPointerUp: (event: AnchorPointerEvent) => void
  onPointerCancel: (event: AnchorPointerEvent) => void
  /** Drops the click that follows a drag. */
  onClickCapture: (event: { stopPropagation(): void; preventDefault?(): void }) => void
}

/**
 * What `useAnchorDrag` returns: whether the user is dragging, and the handlers to spread on the dragged element.
 */
export interface UseAnchorDragResult {
  /** True from the first move past the click tolerance until the pointer is released. */
  dragging: boolean
  /** Spread them on the element (`<div {...handlers}>`) or the mesh (`<mesh {...handlers}>`) to drag. */
  handlers: AnchorDragHandlers
}

interface Grab {
  pointerId: number
  clientX: number
  clientY: number
  grabXPixels: number
  grabYPixels: number
  containerLeft: number
  containerTop: number
  dragging: boolean
}

/**
 * Lets the user drag the `<Anchor>` or `<AnchorHtml>` it is called inside, across the ground: spread `handlers` on the
 * element or mesh to grab, and keep the place in your own state with `onDragEnd`. A press that moves less than a few
 * pixels stays a click; dragging an element that did not call this pans the map. An `<AnchorHtml>` is marked
 * `data-draggable` while this is on, so touch drags move it instead of scrolling the page under cooperative gestures.
 * @example
 * ```tsx
 * import { useState } from 'react'
 * import { AnchorHtml, useAnchorDrag } from '@earthkit/globe/react'
 *
 * const Pin = ({ onMoved }: { onMoved: (position: [number, number]) => void }) => {
 *   const { dragging, handlers } = useAnchorDrag({ onDragEnd: onMoved })
 *   return <div {...handlers} style={{ cursor: dragging ? 'grabbing' : 'grab', touchAction: 'none' }} />
 * }
 *
 * export const Example = () => {
 *   const [position, setPosition] = useState<[number, number]>([2.35, 48.86])
 *   return (
 *     <AnchorHtml position={position}>
 *       <Pin onMoved={setPosition} />
 *     </AnchorHtml>
 *   )
 * }
 * ```
 */
export const useAnchorDrag = ({ onDragStart, onDrag, onDragEnd, disabled = false }: UseAnchorDragOptions = {}): UseAnchorDragResult => {
  const placement = use(AnchorContext)

  if (placement === null) throw new Error('useAnchorDrag: call it inside <Anchor> or <AnchorHtml>, whose element or mesh it drags.')

  const earth = useEarth()
  const container = useControlsContainer(null)
  const [dragging, setDragging] = useState(false)
  const grab = useRef<Grab | null>(null)
  const suppressClick = useRef(false)
  const position = useRef<[number, number]>([0, 0])

  useDraggableMarking(placement, disabled)

  // Plain closures over this render's props: the handlers run in events, after the render that made them.
  const onPointerDown = (event: AnchorPointerEvent) => {
    if (disabled || event.button !== 0 || container === null) return

    position.current = placement.position()
    suppressClick.current = false
    grab.current = createGrab(event, container.getBoundingClientRect(), placement.screenPosition)
    // The press must not also pan the map; no text selection or native drag.
    event.stopPropagation()
    // R3F events carry the native one: the map's controllers listen to it, so it stops here too.
    event.nativeEvent?.stopImmediatePropagation()
    event.preventDefault?.()
    ;(event.currentTarget as Element | undefined)?.setPointerCapture?.(event.pointerId)
  }

  const onPointerMove = (event: AnchorPointerEvent) => {
    const current = grab.current

    if (disabled || current === null || current.pointerId !== event.pointerId) return

    if (!current.dragging) {
      if (Math.hypot(event.clientX - current.clientX, event.clientY - current.clientY) <= CLICK_TOLERANCE_PIXELS) return

      current.dragging = true
      setDragging(true)
      onDragStart?.(position.current)
    }

    const ground = earth.camera.unproject({
      xPixels: event.clientX - current.containerLeft - current.grabXPixels,
      yPixels: event.clientY - current.containerTop - current.grabYPixels,
    })

    if (ground === null) return // over the sky: stay at the last place on the ground

    position.current = [ground[0], ground[1]]
    placement.moveTo(ground[0], ground[1], ground[2])
    onDrag?.(position.current)
  }

  const onPointerUp = (event: AnchorPointerEvent) => {
    const current = grab.current

    if (current === null || current.pointerId !== event.pointerId) return

    grab.current = null
    ;(event.currentTarget as Element | undefined)?.releasePointerCapture?.(event.pointerId)
    if (!current.dragging) return

    setDragging(false)
    // The browser clicks the element after a drag: that click is not the user's.
    suppressClick.current = true
    onDragEnd?.(position.current)
  }

  const onClickCapture = (event: ClickEvent) => swallowClick(suppressClick, event)

  const handlers: AnchorDragHandlers = { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onClickCapture }

  return { dragging, handlers }
}

type ClickEvent = { stopPropagation(): void; preventDefault?(): void }

/** Marks an `<AnchorHtml>` draggable while dragging is on: touch drags then move it instead of scrolling the page. */
const useDraggableMarking = (placement: AnchorPlacement, disabled: boolean): void => {
  useLayoutEffect(() => {
    const element = placement.element

    if (element === null || disabled) return

    element.setAttribute('data-draggable', '')
    // Without it a touch drag scrolls the page and the browser cancels the pointer.
    element.style.touchAction = 'none'

    return () => {
      element.removeAttribute('data-draggable')
      element.style.touchAction = ''
    }
  }, [placement, disabled])
}

/** A press on the dragged element, measured against the map's container. */
const createGrab = (event: AnchorPointerEvent, rectangle: DOMRect, screen: ScreenPosition | null): Grab => {
  return {
    pointerId: event.pointerId,
    clientX: event.clientX,
    clientY: event.clientY,
    // Where it was grabbed, so it does not jump to the pointer.
    grabXPixels: screen === null ? 0 : event.clientX - rectangle.left - screen.xPixels,
    grabYPixels: screen === null ? 0 : event.clientY - rectangle.top - screen.yPixels,
    containerLeft: rectangle.left,
    containerTop: rectangle.top,
    dragging: false,
  }
}

/** Drops the click that follows a drag. */
const swallowClick = (suppressClick: RefObject<boolean>, event: ClickEvent): void => {
  if (!suppressClick.current) return

  suppressClick.current = false
  event.stopPropagation()
  event.preventDefault?.()
}
