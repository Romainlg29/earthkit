import { useEffect, useEffectEvent } from 'react'

import type { LayerEventType, LayerPointerEvent } from '../core/LayerEvents.js'
import { useEarth } from './context.js'

/** The pointer events of a `<StyleLayer>`, over its own features. Each handler gets them in `event.features`, top-most first. */
export interface StyleLayerEventProps {
  /** A click on a feature of this layer. */
  onClick?: (event: LayerPointerEvent<'click'>) => void
  /** A double click on a feature of this layer. */
  onDoubleClick?: (event: LayerPointerEvent<'doubleclick'>) => void
  /** A context menu (right click, long press) on a feature of this layer. */
  onContextMenu?: (event: LayerPointerEvent<'contextmenu'>) => void
  /** The pointer moving over features of this layer. */
  onPointerMove?: (event: LayerPointerEvent<'pointermove'>) => void
  /** The pointer coming onto this layer's features (MapLibre's `mouseenter`). */
  onPointerEnter?: (event: LayerPointerEvent<'pointerenter'>) => void
  /** The pointer leaving this layer's features (MapLibre's `mouseleave`). */
  onPointerLeave?: (event: LayerPointerEvent<'pointerleave'>) => void
  /** The CSS cursor shown while the pointer is over this layer's features, such as `'pointer'`. Default: none. */
  cursor?: string
  /**
   * Sets feature-state `{ hover: true }` on the top-most feature under the pointer and `false` when it leaves; paint it
   * with `['boolean', ['feature-state', 'hover'], false]`. A string names the state key instead of `hover`. Features need
   * ids (the source's `promoteId`). Default: off.
   */
  hoverState?: boolean | string
  /** Extra distance, in pixels, within which a feature counts as under the pointer. Default: 0. */
  tolerancePixels?: number
}

const EVENT_PROPS = {
  click: 'onClick',
  doubleclick: 'onDoubleClick',
  contextmenu: 'onContextMenu',
  pointermove: 'onPointerMove',
  pointerenter: 'onPointerEnter',
  pointerleave: 'onPointerLeave',
} as const satisfies Record<LayerEventType, keyof StyleLayerEventProps>

/**
 * Wires a `<StyleLayer>`'s event props to `earth.layerEvents`, for the layer `id`. Handlers read through `useEffectEvent`, so a new arrow each render re-subscribes nothing.
 * @internal
 */
export const useStyleLayerEvents = (id: string, props: StyleLayerEventProps): void => {
  const earth = useEarth()
  const tolerancePixels = props.tolerancePixels ?? 0
  const onEvent = useEffectEvent((type: LayerEventType, event: LayerPointerEvent) =>
    (props[EVENT_PROPS[type]] as ((event: LayerPointerEvent) => void) | undefined)?.(event),
  )

  // Only the handlers given subscribe: a layer with none costs no query.
  for (const type of Object.keys(EVENT_PROPS) as LayerEventType[]) {
    const present = props[EVENT_PROPS[type]] !== undefined

    // The set of event props is fixed per layer in practice; the hook order stays stable because the loop is over constants.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useEffect(
      () => (present ? earth.layerEvents.addEventListener(type, event => onEvent(type, event), { layers: [id], tolerancePixels }) : undefined),
      [earth, id, type, present, tolerancePixels],
    )
  }

  const { cursor, hoverState } = props

  useEffect(() => (cursor === undefined ? undefined : earth.layerEvents.addCursor([id], cursor, { tolerancePixels })), [earth, id, cursor, tolerancePixels])
  const stateKey = hoverState === true ? 'hover' : hoverState === false || hoverState === undefined ? null : hoverState

  useEffect(
    () => (stateKey === null ? undefined : earth.layerEvents.addHoverState([id], { stateKey, tolerancePixels })),
    [earth, id, stateKey, tolerancePixels],
  )
}
