import { createContext } from 'react'

import type { ScreenPosition } from '../core/projection.js'

/** What `useAnchorDrag` needs of the `<Anchor>` or `<AnchorHtml>` it sits in. */
export interface AnchorPlacement {
  /** The DOM element of an `<AnchorHtml>`, which the hook marks `data-draggable`; null for a three.js `<Anchor>`. */
  readonly element: HTMLElement | null
  /** Where the anchor sits on the screen, for grabbing it off-centre; null when unknown. */
  readonly screenPosition: ScreenPosition | null
  /** The anchor's longitude and latitude now. */
  position(): [longitudeDegrees: number, latitudeDegrees: number]
  /** Moves the anchor to a ground point, keeping its height; `groundHeightMeters` is the terrain's height there. */
  moveTo(longitudeDegrees: number, latitudeDegrees: number, groundHeightMeters: number): void
}

/** The placement of the nearest `<Anchor>` or `<AnchorHtml>`, for `useAnchorDrag`. */
export const AnchorContext = createContext<AnchorPlacement | null>(null)
