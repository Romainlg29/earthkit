import type { SymbolSlotState, SymbolStateTexture } from './symbolMaterial.js'
import type { SymbolFade } from './SymbolPlacement.js'
import type { SymbolTile } from './symbolTiles.js'

const slotState: SymbolSlotState = { xPixels: 0, yPixels: 0, scale: 0, opacity: 0 }

/**
 * Fills the shared slot state for `SymbolStateTexture.write`.
 *
 * @hot
 */
const fillSlotState = (xPixels: number, yPixels: number, scale: number, opacity: number): SymbolSlotState => {
  slotState.xPixels = xPixels
  slotState.yPixels = yPixels
  slotState.scale = scale
  slotState.opacity = opacity

  return slotState
}

/**
 * Writes a shown label's two slots (its anchor, and its text's shift and icon scale), and its glyphs' slots along a line.
 *
 * @hot
 */
const writeLabelState = (tile: SymbolTile, index: number, fade: SymbolFade, state: SymbolStateTexture): void => {
  const slot = tile.slotBase + index * 2
  const scale = tile.screen[index * 3 + 2]!
  // Variable anchors: the text drawn shifted to the anchor placement chose (an icon stays at the point).
  const shifts = tile.candidates[index]!.anchorShifts
  const anchor = tile.candidates[index]!.anchorIndex
  const shiftX = shifts === null ? 0 : shifts[anchor * 2]! * scale
  const shiftY = shifts === null ? 0 : shifts[anchor * 2 + 1]! * scale

  state.write(slot, fillSlotState(tile.screen[index * 3]!, tile.screen[index * 3 + 1]!, scale, fade.opacity))
  state.write(slot + 1, fillSlotState(shiftX, shiftY, tile.iconScales[index]!, 1))
}

/**
 * Writes the slots of a shown line label's glyphs: screen position and angle.
 *
 * @hot
 */
const writeGlyphState = (tile: SymbolTile, index: number, glyphState: SymbolStateTexture): void => {
  const symbols = tile.symbols!
  const glyphStart = symbols.glyphStarts[index]!
  const glyphEnd = glyphStart + symbols.glyphCounts[index]!

  for (let glyph = glyphStart; glyph < glyphEnd; glyph++) {
    glyphState.write(
      tile.glyphSlotBase + glyph,
      fillSlotState(tile.glyphScreen[glyph * 3]!, tile.glyphScreen[glyph * 3 + 1]!, tile.glyphScreen[glyph * 3 + 2]!, 1),
    )
  }
}

/**
 * Writes the state slots of one tile's labels, hiding those not shown; returns how many are shown.
 *
 * @hot
 */
const writeTileState = (tile: SymbolTile, state: SymbolStateTexture, glyphState: SymbolStateTexture, morphing: boolean): number => {
  const count = tile.symbols?.keys.length ?? 0
  let shown = 0

  for (let index = 0; index < count; index++) {
    const fade = tile.fades[index]

    if (morphing || !tile.drawn || tile.projected[index] === 0 || fade == null || fade.opacity <= 0) {
      state.hide(tile.slotBase + index * 2)
      continue
    }

    shown++
    writeLabelState(tile, index, fade, state)
    writeGlyphState(tile, index, glyphState)
  }

  return shown
}

/**
 * Writes every slot's screen position, scale and opacity (none while `morphing`), without uploading; returns how
 * many labels are shown.
 *
 * @internal
 * @hot
 */
export const writeSymbolState = (tiles: Iterable<SymbolTile>, state: SymbolStateTexture, glyphState: SymbolStateTexture, morphing: boolean): number => {
  let shown = 0

  for (const tile of tiles) {
    if (tile.slotBase === -1) continue

    shown += writeTileState(tile, state, glyphState, morphing)
  }

  return shown
}
