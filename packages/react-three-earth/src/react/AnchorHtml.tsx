import { FiberProvider } from 'its-fine'
import { useImperativeHandle, useLayoutEffect, useMemo, type ReactNode, type Ref } from 'react'

import type { AnchorAlignment, ScreenAnchor, ScreenOffset } from '../core/anchorLayout.js'
import { AnchorHtml as AnchorHtmlImpl } from '../core/AnchorHtml.js'
import type { GroundedTuple } from '../core/geographicTuple.js'
import { AnchorContext, type AnchorPlacement } from './anchorContext.js'
import { useControlsContainer } from './controls.js'
import { useEarth, useElementClassName } from './context.js'
import { useDomRoot } from './domRoot.js'
import { useInstance } from './useInstance.js'

/**
 * Where an `<AnchorHtml>` stands and how its element sits, turns and fades on the map.
 */
export interface AnchorHtmlProps {
  /** `[longitudeDegrees, latitudeDegrees, heightMeters]`, compared by value, so an inline array is fine. The height may be 'terrain' (the default). */
  position: GroundedTuple
  /** The point of the element on the position. Default: 'center'. */
  anchor?: ScreenAnchor
  /** Shift on the screen after anchoring, in CSS pixels. */
  offsetPixels?: ScreenOffset
  /** Clockwise turn, in degrees. Default: 0. */
  rotationDegrees?: number
  /** `'map'` turns the element with the map's heading. Default: 'viewport'. */
  rotationAlignment?: AnchorAlignment
  /** `'map'` lays the element on the ground as the camera tilts. Default: 'viewport'. */
  pitchAlignment?: AnchorAlignment
  /** Opacity while terrain hides the element; 0 hides it. Default: 0.2. */
  occludedOpacity?: number
  /** Class names for the element's wrapper `div`, which carries no style of its own. */
  className?: string
  /** Where the element's DOM goes. Default: the element around the canvas. */
  container?: HTMLElement | null
  /** Your markup, rendered in the page's DOM. `useAnchorDrag` works inside. */
  children?: ReactNode
  ref?: Ref<AnchorHtmlImpl>
}

/**
 * Your HTML at a place on the earth, over the canvas, with no look of its own: the markup, the styles and the state
 * are the app's. It follows the map in the frame that draws it, hides behind the globe's horizon and fades behind
 * terrain; `data-visibility` on the wrapper (`visible`, `occluded`, `hidden`) is there for your CSS. Place it
 * anywhere inside `<Earth>`. A popup is an `<AnchorHtml>` that you render while something is selected.
 * @example
 * ```tsx
 * import { AnchorHtml } from '@earthkit/globe/react'
 *
 * declare const setSelected: (id: string) => void
 *
 * export const Example = () => (
 *   <AnchorHtml position={[138.73, 35.36]} anchor="bottom">
 *     <button onClick={() => setSelected('fuji')}>Mount Fuji</button>
 *   </AnchorHtml>
 * )
 * ```
 */
export const AnchorHtml = (props: AnchorHtmlProps) => {
  return (
    <FiberProvider>
      <AnchorHtmlContent {...props} />
    </FiberProvider>
  )
}

const AnchorHtmlContent = ({
  position,
  anchor,
  offsetPixels,
  rotationDegrees = 0,
  rotationAlignment = 'viewport',
  pitchAlignment = 'viewport',
  occludedOpacity = 0.2,
  className,
  container,
  children,
  ref,
}: AnchorHtmlProps) => {
  const earth = useEarth()
  const parent = useControlsContainer(container)
  const [longitudeDegrees, latitudeDegrees, heightMeters = 'terrain'] = position

  // One element for the anchor's life: React renders the children into it.
  const placed = useInstance(
    () => new AnchorHtmlImpl({ element: document.createElement('div'), position: [longitudeDegrees, latitudeDegrees, heightMeters] }),
    [],
  )

  useImperativeHandle(ref, () => placed, [placed])

  useLayoutEffect(() => {
    if (parent === null) return

    placed.addTo(earth, parent)

    return () => void placed.remove()
  }, [placed, earth, parent])
  // Not `dispose`: under StrictMode React runs this cleanup and then the effects again on the same instance.

  useLayoutEffect(() => void placed.setPosition([longitudeDegrees, latitudeDegrees, heightMeters]), [placed, longitudeDegrees, latitudeDegrees, heightMeters])
  useLayoutEffect(() => void placed.setAnchor(anchor ?? 'center'), [placed, anchor])
  const offsetX = offsetPixels?.xPixels ?? 0
  const offsetY = offsetPixels?.yPixels ?? 0

  useLayoutEffect(() => void placed.setOffset({ xPixels: offsetX, yPixels: offsetY }), [placed, offsetX, offsetY])
  useLayoutEffect(() => void placed.setRotation(rotationDegrees), [placed, rotationDegrees])
  useLayoutEffect(() => void placed.setRotationAlignment(rotationAlignment), [placed, rotationAlignment])
  useLayoutEffect(() => void placed.setPitchAlignment(pitchAlignment), [placed, pitchAlignment])
  useLayoutEffect(() => void placed.setOccludedOpacity(occludedOpacity), [placed, occludedOpacity])
  useElementClassName(placed.element, className)

  const placement = useMemo<AnchorPlacement>(
    () => ({
      element: placed.element,
      screenPosition: placed.screenPosition,
      position: () => [placed.getPosition()[0], placed.getPosition()[1]],
      moveTo: (longitude, latitude, groundHeightMeters) => void placed.setPosition([longitude, latitude, placed.getHeight()], groundHeightMeters),
    }),
    [placed],
  )

  useDomRoot(placed.element, <AnchorContext value={placement}>{children}</AnchorContext>)

  return null
}
