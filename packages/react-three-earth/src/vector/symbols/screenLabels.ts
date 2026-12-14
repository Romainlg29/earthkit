import { SYMBOL_LINE } from '../worker/symbols.js'
import type { ScreenLabelHit } from '../worker/types.js'
import type { LabelCandidate, SymbolTile } from './symbolTiles.js'

/** A label on the screen, from `getScreenLabels`. */
export interface ScreenLabelInspection {
  layerIndex: number
  text: string
  xPixels: number
  yPixels: number
  /** Collision box, padding included: left, top, right, bottom. */
  box: [number, number, number, number]
  /** A label along a line: one box per glyph (padding included), which collide; null for a point label. */
  collisionBoxes: Array<[number, number, number, number]> | null
  /** A label along a line: each glyph's angle on the screen in radians (0 reads left to right); null for a point label. */
  glyphAnglesRadians: number[] | null
  opacity: number
  ignorePlacement: boolean
  allowOverlap: boolean
}

type ScreenBox = readonly [number, number, number, number]

/** A label's bounds while it is tested against a box. */
const boundsScratch = new Float64Array(4)

/** Whether the box at `offset` in `values` (left, top, right, bottom) meets `box` widened by `tolerancePixels`. */
const meetsBox = (values: ArrayLike<number>, offset: number, box: ScreenBox, tolerancePixels: number): boolean => {
  return (
    values[offset + 2]! >= box[0] - tolerancePixels &&
    values[offset]! <= box[2] + tolerancePixels &&
    values[offset + 3]! >= box[1] - tolerancePixels &&
    values[offset + 1]! <= box[3] + tolerancePixels
  )
}

/** Whether a label's bounds, and one of its glyph or icon boxes if it has them, meet the box. */
const candidateMeetsBox = (candidate: LabelCandidate, box: ScreenBox, tolerancePixels: number): boolean => {
  boundsScratch[0] = candidate.minimumXPixels
  boundsScratch[1] = candidate.minimumYPixels
  boundsScratch[2] = candidate.maximumXPixels
  boundsScratch[3] = candidate.maximumYPixels
  if (!meetsBox(boundsScratch, 0, box, tolerancePixels)) return false

  const boxes = candidate.boxes

  if (boxes === null) return true

  for (let offset = 0; offset < boxes.length; offset += 4) if (meetsBox(boxes, offset, box, tolerancePixels)) return true

  return false
}

/** Adds the placed labels of a drawn tile that meet the box. */
const collectTileHits = (hits: Array<ScreenLabelHit & { layerIndex: number }>, tile: SymbolTile, box: ScreenBox, tolerancePixels: number): void => {
  const symbols = tile.symbols

  if (!tile.drawn || symbols === null) return

  for (let index = 0; index < symbols.keys.length; index++) {
    const fade = tile.fades[index]
    const candidate = tile.candidates[index]!

    // Placed labels only, as MapLibre: one fading out after a collision no longer answers.
    if (fade == null || fade.opacity <= 0 || fade.target === 0 || tile.projected[index] === 0) continue

    if (!candidateMeetsBox(candidate, box, tolerancePixels)) continue

    const { sourceId, x, y, z, zoom } = tile.request
    const key = symbols.keys[index]!

    hits.push({
      sourceId,
      x,
      y,
      z,
      zoom,
      layerId: key.slice(0, key.indexOf('\u0000')),
      sourceLayer: symbols.sourceLayers[index]!,
      featureIndex: symbols.featureIndices[index]!,
      layerIndex: candidate.layerIndex,
    })
  }
}

/**
 * The labels shown in `tiles` whose box meets this screen box (CSS pixels: left, top, right, bottom, widened by
 * `tolerancePixels`), top style layer first, as feature query hits.
 *
 * @internal
 */
export const hitScreenLabels = (tiles: Iterable<SymbolTile>, box: ScreenBox, tolerancePixels: number): ScreenLabelHit[] => {
  const hits: Array<ScreenLabelHit & { layerIndex: number }> = []

  for (const tile of tiles) collectTileHits(hits, tile, box, tolerancePixels)

  hits.sort((first, second) => second.layerIndex - first.layerIndex)

  return hits.map(({ layerIndex: _layerIndex, ...hit }) => hit)
}

/** Label `index` of a drawn tile as `getScreenLabels` reports it. */
const inspectLabel = (tile: SymbolTile, index: number, opacity: number): ScreenLabelInspection => {
  const symbols = tile.symbols!
  const candidate = tile.candidates[index]!
  const key = symbols.keys[index]!
  const boxes = candidate.boxes

  return {
    layerIndex: candidate.layerIndex,
    text: key.split('\u0000')[1]!,
    xPixels: candidate.xPixels,
    yPixels: candidate.yPixels,
    box: [candidate.minimumXPixels, candidate.minimumYPixels, candidate.maximumXPixels, candidate.maximumYPixels],
    collisionBoxes:
      boxes === null ? null : Array.from({ length: boxes.length / 4 }, (_entry, box) => boxes.slice(box * 4, box * 4 + 4) as [number, number, number, number]),
    glyphAnglesRadians:
      (symbols.flags[index]! & SYMBOL_LINE) === 0
        ? null
        : Array.from({ length: symbols.glyphCounts[index]! }, (_entry, glyph) => tile.glyphScreen[(symbols.glyphStarts[index]! + glyph) * 3 + 2]!),
    opacity,
    ignorePlacement: candidate.ignorePlacement,
    allowOverlap: candidate.allowOverlap,
  }
}

/**
 * The labels of `tiles` on the screen as of the last frame (fading in or shown).
 *
 * @internal
 */
export const getScreenLabels = (tiles: Iterable<SymbolTile>): ScreenLabelInspection[] => {
  const labels: ScreenLabelInspection[] = []

  for (const tile of tiles) {
    const symbols = tile.symbols

    if (!tile.drawn || symbols === null) continue

    for (let index = 0; index < symbols.keys.length; index++) {
      const fade = tile.fades[index]

      if (fade == null || fade.opacity <= 0 || tile.projected[index] === 0) continue

      labels.push(inspectLabel(tile, index, fade.opacity))
    }
  }

  return labels
}
