import type { Color } from '@maplibre/maplibre-gl-style-spec'

import {
  layoutPointLabel,
  lineLabelPaths,
  radialAnchorOffset,
  shapeText,
  textOffsetForAnchor,
  variableAnchorShifts,
  type TextAnchor,
  type TextJustify,
} from './labels.js'
import type { GlyphLookup, ShapedText } from './labelTypes.js'
import { firstAnchor, iconPaddingPixels, prefersVerticalText, type IconPadding } from './layerProperties.js'
import type { TileImages } from './shapeLayers.js'
import type { StyleImages } from './sprites.js'
import type { SymbolCandidate } from './symbolCandidates.js'
import { SymbolBuilder, type ScreenLabelIcon } from './symbols.js'
import { toRgba, type StyleEvaluation } from './styleLayers.js'
import { isInsideTile, representativePoint } from './tileGeometry.js'
import { TILE_EXTENT } from './types.js'

type ScreenLabel = Parameters<SymbolBuilder['add']>[0]
type LabelBase = Omit<ScreenLabel, 'anchor' | 'shaped'>

/** A symbol's placement and text colours at its feature. */
interface TextPaint {
  evaluation: StyleEvaluation
  placement: 'point' | 'line' | 'line-center'
  color: [number, number, number, number]
  haloColor: [number, number, number, number]
  hasText: boolean
}

/** A symbol's style at its feature, evaluated once for its label. */
interface SymbolStyle {
  evaluation: StyleEvaluation
  nextZoomEvaluation: StyleEvaluation
  placement: 'point' | 'line' | 'line-center'
  hasText: boolean
  label: LabelBase & { sizePixels: number; nextZoomSizePixels: number; allowOverlap: boolean; ignorePlacement: boolean }
  lineHeightEms: number
  letterSpacingEms: number
}

/** What a tile's screen labels are laid out at. */
export interface ScreenSymbolOptions {
  zoom: number
  /** Tile units per map pixel at `zoom`. */
  tileUnitsPerPixel: number
  styleImages: StyleImages
  /** Receives the image lookups of the tile's icons. */
  images: TileImages
}

/** Corners of a box turned by `rotation` radians about the origin after a shift. */
const turnedCorners = (half: { width: number; height: number }, shift: { x: number; y: number }, rotation: number) => {
  const cosine = Math.cos(rotation)
  const sine = Math.sin(rotation)

  return [
    [-half.width, -half.height],
    [half.width, -half.height],
    [half.width, half.height],
    [-half.width, half.height],
  ].map(([x, y]) => ({ x: (x! + shift.x) * cosine - (y! + shift.y) * sine, y: (x! + shift.x) * sine + (y! + shift.y) * cosine }))
}

/** How high a point symbol stands (`symbol-height-offset`, `symbol-height-anchor`); nothing for one on the ground. */
const raisedHeight = (layer: SymbolCandidate['layer'], { evaluation, nextZoomEvaluation }: SymbolStyle) => {
  if (!layer.has('layout', 'symbol-height-offset')) return {}

  return {
    heightOffsetMeters: layer.evaluate<number>('layout', 'symbol-height-offset', evaluation),
    nextZoomHeightOffsetMeters: layer.evaluate<number>('layout', 'symbol-height-offset', nextZoomEvaluation),
    absoluteHeight: layer.evaluate<'ground' | 'absolute'>('layout', 'symbol-height-anchor', evaluation) === 'absolute',
  }
}

/**
 * The labels of a tile that face the viewer (`screenSymbols`): point-placed text, laid out once around its anchor, and
 * text along lines. Collision is left to the main thread, which sees every tile on the screen.
 */
export class ScreenSymbolLayout {
  protected readonly builder = new SymbolBuilder()
  protected readonly getGlyph: GlyphLookup
  protected readonly options: ScreenSymbolOptions

  constructor(getGlyph: GlyphLookup, options: ScreenSymbolOptions) {
    this.getGlyph = getGlyph
    this.options = options
  }

  add(symbol: SymbolCandidate): void {
    const paint = this.textPaint(symbol)

    if (!paint.hasText && (symbol.iconId === null || paint.placement !== 'point')) return

    const style = this.symbolStyle(symbol, paint)

    if (paint.placement !== 'point') this.addLineLabel(symbol, style)
    else this.addPointLabel(symbol, style)
  }

  build() {
    return this.builder.build()
  }

  /** A symbol's placement and text colours: enough to skip a symbol that draws nothing before evaluating the rest. */
  protected textPaint({ layer, feature, state, sections }: SymbolCandidate): TextPaint {
    const { zoom } = this.options
    const evaluation: StyleEvaluation = { zoom, feature, featureState: state }
    const placement = layer.evaluate<'point' | 'line' | 'line-center'>('layout', 'symbol-placement', evaluation)
    const opacity = layer.evaluate<number>('paint', 'text-opacity', evaluation)
    const color = layer.evaluateColor('text-color', evaluation, opacity)
    const haloColor = toRgba(layer.evaluate<Color>('paint', 'text-halo-color', evaluation), opacity)

    return { evaluation, placement, color, haloColor, hasText: sections.length > 0 && (color[3] > 0 || haloColor[3] > 0) }
  }

  protected symbolStyle(symbol: SymbolCandidate, { evaluation, placement, color, haloColor, hasText }: TextPaint): SymbolStyle {
    const { layer, feature, state } = symbol
    const nextZoomEvaluation: StyleEvaluation = { zoom: this.options.zoom + 1, feature, featureState: state }
    const label = {
      offset: { x: 0, y: 0 },
      rotationRadians: 0,
      sizePixels: layer.evaluate<number>('layout', 'text-size', evaluation),
      nextZoomSizePixels: layer.evaluate<number>('layout', 'text-size', nextZoomEvaluation),
      paddingPixels: layer.evaluate<number>('layout', 'text-padding', evaluation),
      allowOverlap: layer.evaluate<boolean>('layout', 'text-allow-overlap', evaluation),
      ignorePlacement: layer.evaluate<boolean>('layout', 'text-ignore-placement', evaluation),
      layerIndex: layer.index,
      sortKey: symbol.sortKey,
      color,
      haloColor,
      haloWidthPixels: layer.evaluate<number>('paint', 'text-halo-width', evaluation),
      key: `${layer.id}\u0000${symbol.text}${symbol.iconId === null ? '' : `\u0000${symbol.iconId}`}`,
      sourceLayer: symbol.sourceLayer,
      featureIndex: symbol.featureIndex,
    }
    const lineHeightEms = layer.evaluate<number>('layout', 'text-line-height', evaluation)
    const letterSpacingEms = layer.evaluate<number>('layout', 'text-letter-spacing', evaluation)

    return { evaluation, nextZoomEvaluation, placement, hasText, label, lineHeightEms, letterSpacingEms }
  }

  /** Along the line on the screen: one row of glyphs, laid along the projected line every frame. */
  protected addLineLabel(symbol: SymbolCandidate, style: SymbolStyle): void {
    if (symbol.type === 1) return

    const { layer } = symbol
    const { evaluation, label, lineHeightEms, letterSpacingEms } = style
    const { tileUnitsPerPixel } = this.options
    const shaped = shapeText(symbol.sections, { maximumWidthEms: 0, lineHeightEms, letterSpacingEms, anchor: 'center', justify: 'center' }, this.getGlyph)

    if (shaped === null) return

    const pixelsToUnits = (label.sizePixels / 24) * tileUnitsPerPixel
    const labelLengthUnits = (shaped.right - shaped.left) * pixelsToUnits
    // Half the label is needed on each side of the anchor at the tile's own scale. The tile can show down to
    // half that scale (camera zoom just above the coarser level), and labels far from the screen centre shrink
    // less than the ground under them (the perspective ratio): two label lengths at the larger size each side.
    const windowUnits = 2 * (shaped.right - shaped.left) * (Math.max(label.sizePixels, label.nextZoomSizePixels) / 24) * tileUnitsPerPixel
    const options = {
      spacingUnits: layer.evaluate<number>('layout', 'symbol-spacing', evaluation) * tileUnitsPerPixel,
      center: style.placement === 'line-center',
      extent: TILE_EXTENT,
      windowUnits,
    }
    const maximumAngleRadians = (layer.evaluate<number>('layout', 'text-max-angle', evaluation) * Math.PI) / 180
    const keepUpright = layer.evaluate<boolean>('layout', 'text-keep-upright', evaluation)

    for (const line of symbol.geometry) {
      for (const path of lineLabelPaths(line, labelLengthUnits, options)) {
        this.builder.add({ ...label, anchor: path.points[path.anchorIndex]!, shaped, line: { ...path, maximumAngleRadians, keepUpright } })
      }
    }
  }

  /** The anchors placement may pick for a point label's text (`text-variable-anchor`); none without text. */
  protected variableAnchors({ layer }: SymbolCandidate, style: SymbolStyle): readonly TextAnchor[] {
    if (!style.hasText || !layer.has('layout', 'text-variable-anchor')) return []

    return layer.evaluate<TextAnchor[] | undefined>('layout', 'text-variable-anchor', style.evaluation) ?? []
  }

  /** The text of a point label, shaped around its anchor; null without text. */
  protected shapePointText(symbol: SymbolCandidate, style: SymbolStyle, variableAnchors: readonly TextAnchor[]): ShapedText | null {
    if (!style.hasText) return null

    const { layer, feature } = symbol
    const { evaluation } = style
    const { zoom } = this.options

    return shapeText(
      symbol.sections,
      {
        maximumWidthEms: layer.evaluate<number>('layout', 'text-max-width', evaluation),
        lineHeightEms: style.lineHeightEms,
        letterSpacingEms: style.letterSpacingEms,
        // Variable anchors: laid out centred, then shifted to the anchor placement picks.
        anchor: variableAnchors.length > 0 ? 'center' : firstAnchor(layer, zoom, feature),
        justify: layer.evaluate<TextJustify>('layout', 'text-justify', evaluation),
        vertical: prefersVerticalText(layer, zoom, feature),
      },
      this.getGlyph,
    )
  }

  /** How a point symbol collides: both text and icon must allow overlap (or ignore placement); an icon alone by its own. */
  protected placementRules(symbol: SymbolCandidate, style: SymbolStyle, shaped: ShapedText | null, icon: ScreenLabelIcon | undefined) {
    const { layer } = symbol
    const { evaluation, label } = style
    const iconAllowsOverlap = icon === undefined || layer.evaluate<boolean>('layout', 'icon-allow-overlap', evaluation)
    const iconIgnoresPlacement = icon === undefined || layer.evaluate<boolean>('layout', 'icon-ignore-placement', evaluation)

    if (shaped !== null) return { allowOverlap: label.allowOverlap && iconAllowsOverlap, ignorePlacement: label.ignorePlacement && iconIgnoresPlacement }

    return {
      // An icon alone: the label scales with icon-size instead of text-size.
      sizePixels: icon!.sizePixels,
      nextZoomSizePixels: icon!.nextZoomSizePixels,
      paddingPixels: iconPaddingPixels(layer.evaluate<IconPadding>('layout', 'icon-padding', evaluation)),
      allowOverlap: iconAllowsOverlap,
      ignorePlacement: iconIgnoresPlacement,
    }
  }

  protected addPointLabel(symbol: SymbolCandidate, style: SymbolStyle): void {
    const { layer } = symbol
    const { evaluation, label } = style
    const anchor = representativePoint(symbol.type, symbol.geometry)

    if (!isInsideTile(anchor)) return

    const variableAnchors = this.variableAnchors(symbol, style)
    const shaped = this.shapePointText(symbol, style, variableAnchors)
    const icon = symbol.iconId === null ? undefined : this.layoutIcon(symbol, symbol.iconId, style)

    if (shaped === null && icon === undefined) return

    const placementRules = { ...this.placementRules(symbol, style, shaped, icon), ...raisedHeight(layer, style) }
    const [offsetX = 0, offsetY = 0] = layer.evaluate<number[]>('layout', 'text-offset', evaluation)
    const rotationRadians = (layer.evaluate<number>('layout', 'text-rotate', evaluation) * Math.PI) / 180
    const iconPart = icon === undefined ? {} : { icon }

    if (shaped === null || variableAnchors.length === 0) {
      this.builder.add({ ...label, ...placementRules, anchor, shaped, ...iconPart, offset: { x: offsetX * 24, y: offsetY * 24 }, rotationRadians })

      return
    }

    // The radial offset when set above 0, else text-offset pointed away from the point (MapLibre's rule).
    const radialEms = layer.has('layout', 'text-radial-offset') ? layer.evaluate<number>('layout', 'text-radial-offset', evaluation) : 0
    const radial = radialEms > 0 ? radialEms : null
    const box = layoutPointLabel(shaped, { rotationRadians }).boxes[0]

    if (box === undefined) return

    const anchorShifts = variableAnchorShifts(box, variableAnchors, variableAnchor => {
      const offset = radial !== null ? radialAnchorOffset(variableAnchor, radial) : textOffsetForAnchor(variableAnchor, { x: offsetX, y: offsetY })

      return { x: offset.x * 24, y: offset.y * 24 }
    })

    this.builder.add({ ...label, ...placementRules, anchor, shaped, ...iconPart, offset: { x: 0, y: 0 }, rotationRadians, anchorShifts })
  }

  /**
   * A symbol's icon around its anchor, in image pixels at icon-size 1, with `icon-size` at the tile's zoom and one
   * deeper for the main thread to scale it by. `icon-anchor`, `icon-offset` (scaled by icon-size with the icon) and
   * `icon-rotate` apply. Undefined when the image is missing or the icon invisible.
   */
  protected layoutIcon({ layer }: SymbolCandidate, id: string, { evaluation, nextZoomEvaluation }: SymbolStyle): ScreenLabelIcon | undefined {
    const { styleImages, images } = this.options

    images.used.add(id)
    const rectangle = styleImages.getIcon(id)

    if (rectangle === null) {
      if (styleImages.isMissing(id)) images.missing.add(id)

      return undefined
    }

    const opacity = layer.evaluate<number>('paint', 'icon-opacity', evaluation)

    if (opacity <= 0) return undefined

    const width = rectangle.width / rectangle.pixelRatio
    const height = rectangle.height / rectangle.pixelRatio
    const iconAnchor = layer.evaluate<TextAnchor>('layout', 'icon-anchor', evaluation)
    const [offsetX = 0, offsetY = 0] = layer.evaluate<number[]>('layout', 'icon-offset', evaluation)
    const centred = { minimumX: -width / 2, minimumY: -height / 2, maximumX: width / 2, maximumY: height / 2 }
    const [shiftX = 0, shiftY = 0] = variableAnchorShifts(centred, [iconAnchor], () => ({ x: offsetX, y: offsetY }))
    const rotation = (layer.evaluate<number>('layout', 'icon-rotate', evaluation) * Math.PI) / 180
    const corners = turnedCorners({ width: width / 2, height: height / 2 }, { x: shiftX, y: shiftY }, rotation)
    const box = {
      minimumX: Math.min(...corners.map(corner => corner.x)),
      minimumY: Math.min(...corners.map(corner => corner.y)),
      maximumX: Math.max(...corners.map(corner => corner.x)),
      maximumY: Math.max(...corners.map(corner => corner.y)),
    }
    const tinted = rectangle.sdf

    return {
      rectangle,
      sizePixels: 24 * layer.evaluate<number>('layout', 'icon-size', evaluation),
      nextZoomSizePixels: 24 * layer.evaluate<number>('layout', 'icon-size', nextZoomEvaluation),
      corners,
      box,
      sdf: tinted,
      // A colour image keeps its colours, faded by icon-opacity; an SDF image takes icon-color and a halo.
      color: tinted ? layer.evaluateColor('icon-color', evaluation, opacity) : [255, 255, 255, Math.round(255 * Math.min(1, opacity))],
      haloColor: tinted ? toRgba(layer.evaluate<Color>('paint', 'icon-halo-color', evaluation), opacity) : [0, 0, 0, 0],
      haloWidthPixels: tinted ? layer.evaluate<number>('paint', 'icon-halo-width', evaluation) : 0,
    }
  }
}
