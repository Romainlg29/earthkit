import type { Color } from '@maplibre/maplibre-gl-style-spec'

import type { GlyphProvider } from './glyphs.js'
import { CollisionGrid, layoutLineLabels, layoutPointLabel, shapeText, TextBuilder, type Box, type TextJustify } from './labels.js'
import type { GlyphLookup } from './labelTypes.js'
import { firstAnchor, prefersVerticalText } from './layerProperties.js'
import { loadCandidateGlyphs, type SymbolCandidate } from './symbolCandidates.js'
import { toRgba, type StyleEvaluation } from './styleLayers.js'
import { isInsideTile, representativePoint } from './tileGeometry.js'
import { TILE_EXTENT } from './types.js'

/** A label drawn in a tile: its boxes, in tile units, and the feature it labels. */
export interface PlacedLabel {
  layerId: string
  sourceLayer: string
  featureIndex: number
  boxes: Box[]
}

/** What a tile's draped labels are laid out at. */
export interface DrapedLabelOptions {
  zoom: number
  unitsPerPixel: number
  /** Every label faces the viewer instead (`screenSymbols`): draped tiles lay out none. */
  screenSymbols: boolean
  signal?: AbortSignal
  /** Receives the labels placed, for `queryRenderedFeatures`. */
  placed?: PlacedLabel[]
}

type LabelQuads = Parameters<TextBuilder['addLabel']>[0]

/** A symbol's text style at its feature, evaluated once for all of its labels. */
interface LabelStyle {
  evaluation: StyleEvaluation
  placement: 'point' | 'line' | 'line-center'
  textScale: number
  pixelsToUnits: number
  paddingUnits: number
  allowOverlap: boolean
  ignorePlacement: boolean
  paint: { color: [number, number, number, number]; haloColor: [number, number, number, number]; haloWidthPixels: number }
  lineHeightEms: number
  letterSpacingEms: number
}

/** The labels of one tile drawn on the ground, skipping those that collide with labels already placed in the tile. */
class DrapedLabelLayout {
  protected readonly collisions = new CollisionGrid()
  protected readonly text = new TextBuilder()
  protected readonly getGlyph: GlyphLookup
  protected readonly options: DrapedLabelOptions

  constructor(getGlyph: GlyphLookup, options: DrapedLabelOptions) {
    this.getGlyph = getGlyph
    this.options = options
  }

  add(symbol: SymbolCandidate): void {
    // Draped labels draw text only: icons face the viewer.
    if (symbol.sections.length === 0) return

    const style = this.labelStyle(symbol)

    if (style === null) return

    if (style.placement === 'point') this.addPointLabel(symbol, style)
    else this.addLineLabels(symbol, style)
  }

  build() {
    return this.text.build()
  }

  /** The symbol's text style; null when its text and halo are transparent. */
  protected labelStyle({ layer, feature, state }: SymbolCandidate): LabelStyle | null {
    const { zoom, unitsPerPixel } = this.options
    const evaluation: StyleEvaluation = { zoom, feature, featureState: state }
    const placement = layer.evaluate<'point' | 'line' | 'line-center'>('layout', 'symbol-placement', evaluation)
    const size = layer.evaluate<number>('layout', 'text-size', evaluation)
    const textScale = size / 24
    const paddingUnits = layer.evaluate<number>('layout', 'text-padding', evaluation) * unitsPerPixel
    const allowOverlap = layer.evaluate<boolean>('layout', 'text-allow-overlap', evaluation)
    const ignorePlacement = layer.evaluate<boolean>('layout', 'text-ignore-placement', evaluation)
    const opacity = layer.evaluate<number>('paint', 'text-opacity', evaluation)
    const paint = {
      color: layer.evaluateColor('text-color', evaluation, opacity),
      haloColor: toRgba(layer.evaluate<Color>('paint', 'text-halo-color', evaluation), opacity),
      haloWidthPixels: layer.evaluate<number>('paint', 'text-halo-width', evaluation),
    }

    if (paint.color[3] === 0 && paint.haloColor[3] === 0) return null

    return {
      evaluation,
      placement,
      textScale,
      pixelsToUnits: unitsPerPixel * textScale,
      paddingUnits,
      allowOverlap,
      ignorePlacement,
      paint,
      lineHeightEms: layer.evaluate<number>('layout', 'text-line-height', evaluation),
      letterSpacingEms: layer.evaluate<number>('layout', 'text-letter-spacing', evaluation),
    }
  }

  protected tryPlace(symbol: SymbolCandidate, style: LabelStyle, quads: LabelQuads, boxes: Box[]): void {
    if (!style.allowOverlap && this.collisions.overlaps(boxes)) return

    if (!style.ignorePlacement) this.collisions.insert(boxes)

    this.text.addLabel(quads, style.paint, style.textScale)
    this.options.placed?.push({ layerId: symbol.layer.id, sourceLayer: symbol.sourceLayer, featureIndex: symbol.featureIndex, boxes })
  }

  protected addPointLabel(symbol: SymbolCandidate, style: LabelStyle): void {
    const { layer, feature } = symbol
    const { evaluation } = style
    const { zoom } = this.options
    const anchor = representativePoint(symbol.type, symbol.geometry)

    if (!isInsideTile(anchor)) return

    const shaped = shapeText(
      symbol.sections,
      {
        maximumWidthEms: layer.evaluate<number>('layout', 'text-max-width', evaluation),
        lineHeightEms: style.lineHeightEms,
        letterSpacingEms: style.letterSpacingEms,
        anchor: firstAnchor(layer, zoom, feature),
        justify: layer.evaluate<TextJustify>('layout', 'text-justify', evaluation),
        vertical: prefersVerticalText(layer, zoom, feature),
      },
      this.getGlyph,
    )

    if (shaped === null) return

    const [offsetX = 0, offsetY = 0] = layer.evaluate<number[]>('layout', 'text-offset', evaluation)
    const rotation = (layer.evaluate<number>('layout', 'text-rotate', evaluation) * Math.PI) / 180
    const { quads, boxes } = layoutPointLabel(shaped, {
      anchor,
      pixelsToUnits: style.pixelsToUnits,
      offset: { x: offsetX * 24, y: offsetY * 24 },
      rotationRadians: rotation,
      paddingUnits: style.paddingUnits,
    })

    this.tryPlace(symbol, style, quads, boxes)
  }

  protected addLineLabels(symbol: SymbolCandidate, style: LabelStyle): void {
    if (symbol.type === 1) return

    const { layer } = symbol
    const { evaluation } = style
    const { lineHeightEms, letterSpacingEms } = style
    const shaped = shapeText(symbol.sections, { maximumWidthEms: 0, lineHeightEms, letterSpacingEms, anchor: 'center', justify: 'center' }, this.getGlyph)

    if (shaped === null) return

    const options = {
      pixelsToUnits: style.pixelsToUnits,
      spacingUnits: layer.evaluate<number>('layout', 'symbol-spacing', evaluation) * this.options.unitsPerPixel,
      maximumAngleRadians: (layer.evaluate<number>('layout', 'text-max-angle', evaluation) * Math.PI) / 180,
      keepUpright: layer.evaluate<boolean>('layout', 'text-keep-upright', evaluation),
      paddingUnits: style.paddingUnits,
      center: style.placement === 'line-center',
      extent: TILE_EXTENT,
    }

    for (const line of symbol.geometry) {
      for (const { quads, boxes } of layoutLineLabels(shaped, line, options)) this.tryPlace(symbol, style, quads, boxes)
    }
  }
}

/**
 * Places a tile's draped labels, top-most style layer first (as MapLibre does), then by `symbol-sort-key`, skipping
 * those that collide with labels already placed in this tile. Null without labels to draw.
 */
export const layoutDrapedLabels = async (glyphs: GlyphProvider, symbols: SymbolCandidate[], options: DrapedLabelOptions) => {
  if (symbols.length === 0 || options.screenSymbols) return null

  await loadCandidateGlyphs(glyphs, symbols)
  options.signal?.throwIfAborted()

  symbols.sort((first, second) => second.layer.index - first.layer.index || first.sortKey - second.sortKey || first.order - second.order)
  const layout = new DrapedLabelLayout((fontStack, codePoint) => glyphs.get(fontStack, codePoint), options)

  for (const symbol of symbols) layout.add(symbol)

  return layout.build()
}
