import type { AtlasGlyph } from './glyphs.js'

/** A run of text with one font stack and scale. */
export interface TextSection {
  text: string
  fontStack: string
  scale: number
}

export type TextAnchor = 'center' | 'left' | 'right' | 'top' | 'bottom' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
export type TextJustify = 'auto' | 'left' | 'center' | 'right'

export interface ShapingOptions {
  /** Maximum line width in ems before wrapping; 0 or Infinity for no wrapping. */
  maximumWidthEms: number
  lineHeightEms: number
  letterSpacingEms: number
  anchor: TextAnchor
  justify: TextJustify
  /**
   * `text-writing-mode` vertical: lines become columns read top to bottom, right to left; CJK characters stand
   * upright, others turn 90° clockwise. Text with no CJK character, or with right-to-left text, stays horizontal.
   */
  vertical?: boolean
}

/** A glyph positioned in pixels of a 24 px font, relative to the label anchor (y down). */
export interface ShapedGlyph {
  glyph: AtlasGlyph
  /** The code point drawn (after Arabic shaping and bracket mirroring). */
  codePoint: number
  /** Top-left of the padded glyph bitmap. */
  x: number
  y: number
  scale: number
  /** Horizontal centre of the glyph's advance, for placing glyphs along a line. */
  centerX: number
  /**
   * Turned 90° clockwise (a Latin letter in vertical text): the bitmap's top-left corner is at `x`, `y`, its width
   * runs down and its height runs left.
   */
  rotated?: boolean
}

export interface ShapedText {
  glyphs: ShapedGlyph[]
  /** Bounds of the text block (from advances and line heights), in pixels of a 24 px font. */
  left: number
  top: number
  right: number
  bottom: number
}

export type GlyphLookup = (fontStack: string, codePoint: number) => AtlasGlyph | null
