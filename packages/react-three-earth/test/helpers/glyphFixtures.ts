import type { Glyph } from '../../src/vector/worker/glyphs.js'

/** A fake local glyph: every character is a 10 × 14 box with a 12-pixel advance (spaces: no bitmap). */
export const drawLocalGlyph = (_fontStack: string, codePoint: number): Glyph => ({
  id: codePoint,
  bitmap: codePoint === 32 ? null : new Uint8Array(16 * 20).fill(200),
  width: codePoint === 32 ? 0 : 10,
  height: codePoint === 32 ? 0 : 14,
  left: 1,
  top: -6,
  advance: 12,
})
