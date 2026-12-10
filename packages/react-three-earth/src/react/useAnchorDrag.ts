import { use, useLayoutEffect, useRef, useState } from 'react'

import { CLICK_TOLERANCE_PIXELS } from '../core/anchorLayout.js'
import type { GeographicTuple } from '../core/geographicTuple.js'
import { AnchorContext } from './anchorContext.js'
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
}

export interface UseAnchorDragOptions {
  /** The user started dragging: the anchor's place. */
  onDragStart?: (position: GeographicTuple) => void
  /** The anchor moved under the pointer: fires on every pointer move while dragging. */
  onDrag?: (position: GeographicTuple) => void
  /**
   * The user let go: the anchor's new place. Store it in your state and pass it as `position`: the anchor stays where
   * it was dropped, but jumps back to its `position` the next time that changes.
   */
  onDragEnd?: (position: GeographicTuple) => void
  /** Turns dragging off without unmounting the handlers. Default: false. */
  disabled?: boolean
}

/** What to spread on the element or mesh the user grabs. */
export interface AnchorDragHandlers {
  onPointerDown: (event: AnchorPointerEvent) => void
  onPointerMove: (event: AnchorPointerEvent) => void
  onPointerUp: (event: AnchorPointerEvent) => void
  onPointerCancel: (event: AnchorPointerEvent) => void
}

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
 * const Pin = () => {
 *   const { dragging, handlers } = useAnchorDrag({ onDragEnd: setPosition })
 *   return <div {...handlers} style={{ cursor: dragging ? 'grabbing' : 'grab', touchAction: 'none' }} />
 * }
 * <AnchorHtml position={position}><Pin /></AnchorHtml>
 */
export const useAnchorDrag = ({ onDragStart, onDrag, onDragEnd, disabled = false }: UseAnchorDragOptions = {}): UseAnchorDragResult => {
  const placement = use(AnchorContext)
  if (placement === null) throw new Error('useAnchorDrag: call it inside <Anchor> or <AnchorHtml>, whose element or mesh it drags.')
  const earth = useEarth()
  const container = useControlsContainer(null)
  const [dragging, setDragging] = useState(false)
  const grab = useRef<Grab | null>(null)
  const position = useRef<GeographicTuple>([0, 0, 0])

  useLayoutEffect(() => {
    const element = placement.element
    if (element === null || disabled) return
    element.setAttribute('data-draggable', '')
    return () => element.removeAttribute('data-draggable')
  }, [placement, disabled])

  // Plain closures over this render's props: the handlers run in events, after the render that made them.
  const onPointerDown = (event: AnchorPointerEvent) => {
    if (disabled || event.button !== 0 || container === null) return
    const rectangle = container.getBoundingClientRect()
    const screen = placement.screenPosition
    grab.current = {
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
    // The press must not also pan the map; no text selection or native drag.
    event.stopPropagation()
    event.preventDefault?.()
    ;(event.currentTarget as Element | undefined)?.setPointerCapture?.(event.pointerId)
  }

  const onPointerMove = (event: AnchorPointerEvent) => {
    const current = grab.current
    if (current === null || current.pointerId !== event.pointerId) return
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
    position.current = [ground.longitudeDegrees, ground.latitudeDegrees, ground.heightMeters]
    placement.moveTo(ground.longitudeDegrees, ground.latitudeDegrees, ground.heightMeters)
    onDrag?.(position.current)
  }

  const onPointerUp = (event: AnchorPointerEvent) => {
    const current = grab.current
    if (current === null || current.pointerId !== event.pointerId) return
    grab.current = null
    ;(event.currentTarget as Element | undefined)?.releasePointerCapture?.(event.pointerId)
    if (!current.dragging) return
    setDragging(false)
    onDragEnd?.(position.current)
  }

  const handlers: AnchorDragHandlers = { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp }
  return { dragging, handlers }
}
