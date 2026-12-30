import type { Rgba } from './styleLayers.js'

export interface Point {
  x: number
  y: number
}

export type LineCap = 'butt' | 'round' | 'square'
export type LineJoin = 'miter' | 'bevel' | 'round'

export interface LineStyle {
  /** Full width, in tile units. */
  width: number
  /** Signed offset of the line's centre to the right of its direction, in tile units. Default: 0. */
  offset?: number
  /** Gap in the middle of the line (two lines of `width` either side), in tile units. Default: 0. */
  gapWidth?: number
  cap?: LineCap
  join?: LineJoin
  /** Miter length limit, in multiples of the width, beyond which a miter becomes a bevel. Default: 2. */
  miterLimit?: number
  /** Width of the fade at each edge (`line-blur`), in tile units. Default: 0 (sharp). */
  blurWidth?: number
  /** Alternating dash and gap lengths in tile units. Empty or undefined: solid. */
  dashes?: readonly number[]
  /**
   * Colours the line along its length (`line-gradient`) instead of with the current colour: the line is split into
   * pieces at most `stepUnits` long, and each vertex takes the colour at its distance from the line's start.
   */
  gradient?: LineGradient
}

/** A colour along a line, by distance from its start in tile units. */
export interface LineGradient {
  colorAt(distance: number): Rgba
  /** The longest piece between two colour samples, in tile units. */
  stepUnits: number
}

/**
 * How shapes added after `setPattern` map onto the repeated image, in image pixels. `plane`: fills, at a fixed
 * scale in tile space, with the image pixel at the tile's top-left corner given (for seamless tiles). `line`:
 * along the line and across its width, the image stretched so its height spans the line's width.
 */
export type PatternMapping = { kind: 'plane'; imagePixelsPerUnit: number; originX: number; originY: number } | { kind: 'line' }

/** What `addStroke` carries from one point of the line to the next. */
export interface StrokeState {
  leftEdge: number
  rightEdge: number
  join: LineJoin
  miterLimit: number
  cap: LineCap
  /** Distance along the line at each point, for a line pattern; null without one. */
  distances: number[] | null
  previousLeft: number
  previousRight: number
}
