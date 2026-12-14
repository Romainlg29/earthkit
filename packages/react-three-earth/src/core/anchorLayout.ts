import type { ScreenPosition } from './projection.js'

/**
 * The point of an element that sits on its position: its centre, an edge's middle or a corner. `'bottom'`
 * puts the element's bottom edge on the point, so the element stands above it.
 */
export type ScreenAnchor = 'center' | 'top' | 'bottom' | 'left' | 'right' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

/** A pointer that moves less than this between press and release clicks; more is a drag or a pan. */
export const CLICK_TOLERANCE_PIXELS = 3

/**
 * How an anchored element turns and tilts. `'viewport'` keeps it upright on the screen; `'map'` turns it with the
 * map's heading (`rotationAlignment`) or lays it on the ground (`pitchAlignment`); `'auto'` is `'viewport'`
 * for the rotation and follows the rotation alignment for the pitch, as in MapLibre.
 */
export type AnchorAlignment = 'viewport' | 'map' | 'auto'

/** A shift on the screen in CSS pixels: `xPixels` to the right, `yPixels` down. */
export interface ScreenOffset {
  xPixels: number
  yPixels: number
}

/**
 * Where the anchor sits inside an element's box: 0 is the left (top) edge, 1 the right (bottom) one.
 *
 * @example
 * ```ts
 * import { anchorFraction } from '@earthkit/globe'
 *
 * anchorFraction('bottom-right') // { x: 1, y: 1 }
 * ```
 */
export const anchorFraction = (anchor: ScreenAnchor): { x: number; y: number } => {
  const x = anchor === 'left' || anchor.endsWith('-left') ? 0 : anchor === 'right' || anchor.endsWith('-right') ? 1 : 0.5
  const y = anchor.startsWith('top') ? 0 : anchor.startsWith('bottom') ? 1 : 0.5

  return { x, y }
}

const ZERO_OFFSET: ScreenOffset = { xPixels: 0, yPixels: 0 }

/** How `anchoredTransform` places an element on its point. */
export interface AnchoredPlacement {
  /** The point of the element put on the screen position. */
  anchor: ScreenAnchor
  /** Shift after anchoring, in pixels. Default: none. */
  offset?: ScreenOffset
  /** Clockwise turn around the anchor. Default: 0. */
  rotationDegrees?: number
  /** Tilt around the horizontal axis through the anchor. Default: 0. */
  tiltDegrees?: number
}

/**
 * The CSS `transform` that puts an element's `anchor` on `point` (pixel-rounded), shifted by `offset`, then
 * tilted by `tiltDegrees` around the horizontal axis and turned clockwise by `rotationDegrees`, both around
 * the anchor (set `transform-origin` with `anchorTransformOrigin`). The element sits at the top-left corner of
 * its container.
 *
 * @example
 * ```ts
 * import { anchoredTransform } from '@earthkit/globe'
 *
 * declare const element: HTMLElement
 *
 * element.style.transform = anchoredTransform({ xPixels: 320, yPixels: 240 }, { anchor: 'bottom', offset: { xPixels: 0, yPixels: -8 } })
 * ```
 */
export const anchoredTransform = (point: ScreenPosition, placement: Readonly<AnchoredPlacement>): string => {
  const { anchor, offset = ZERO_OFFSET, rotationDegrees = 0, tiltDegrees = 0 } = placement
  const { x, y } = anchorFraction(anchor)
  const left = Math.round(point.xPixels + offset.xPixels)
  const top = Math.round(point.yPixels + offset.yPixels)
  let transform = `translate(${left}px, ${top}px) translate(${-x * 100}%, ${-y * 100}%)`

  if (tiltDegrees !== 0) transform += ` rotateX(${round(tiltDegrees)}deg)`

  if (rotationDegrees !== 0) transform += ` rotateZ(${round(rotationDegrees)}deg)`

  return transform
}

/**
 * The CSS `transform-origin` at an anchor, so rotations turn around the point on the map.
 *
 * @example
 * ```ts
 * import { anchorTransformOrigin } from '@earthkit/globe'
 *
 * declare const element: HTMLElement
 *
 * element.style.transformOrigin = anchorTransformOrigin('bottom') // "50% 100%"
 * ```
 */
export const anchorTransformOrigin = (anchor: ScreenAnchor): string => {
  const { x, y } = anchorFraction(anchor)

  return `${x * 100}% ${y * 100}%`
}

/** An anchored element's own rotation and how it aligns, for `anchorRotation`. */
export interface AnchorRotationOptions {
  /** Its own clockwise turn, in degrees. */
  rotationDegrees: number
  rotationAlignment: AnchorAlignment
  pitchAlignment: AnchorAlignment
}

/**
 * An anchored element's screen rotation and tilt, in degrees, from its alignments and the camera's heading and pitch at
 * the element. With `'map'` rotation it turns against the heading so it keeps pointing the same way on the
 * ground; with `'map'` pitch it tilts by the camera's angle from straight down, lying on the ground.
 *
 * @example
 * ```ts
 * import { anchorRotation } from '@earthkit/globe'
 *
 * const { rotationDegrees, tiltDegrees } = anchorRotation({ rotationDegrees: 0, rotationAlignment: 'map', pitchAlignment: 'map' }, 30, -45)
 * console.log(rotationDegrees, tiltDegrees)
 * ```
 */
export const anchorRotation = (
  { rotationDegrees, rotationAlignment, pitchAlignment }: Readonly<AnchorRotationOptions>,
  headingDegrees: number,
  pitchDegrees: number,
): { rotationDegrees: number; tiltDegrees: number } => {
  const rotationOnMap = rotationAlignment === 'map'
  const pitchOnMap = pitchAlignment === 'map' || (pitchAlignment === 'auto' && rotationOnMap)

  return {
    rotationDegrees: rotationOnMap ? rotationDegrees - headingDegrees : rotationDegrees,
    // Pitch -90 looks straight down: no tilt. Clamped short of edge-on, where the element would vanish.
    tiltDegrees: pitchOnMap ? Math.min(85, Math.max(0, 90 + pitchDegrees)) : 0,
  }
}

const round = (degrees: number): number => {
  return Math.round(degrees * 100) / 100
}
