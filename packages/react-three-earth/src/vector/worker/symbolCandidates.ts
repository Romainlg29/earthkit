import { Formatted } from '@maplibre/maplibre-gl-style-spec'

import type { GlyphProvider } from './glyphs.js'
import { mirroredCodePoints, shapeSectionsForScripts, verticalFormCodePoints, type TextSection } from './labels.js'
import { resolveTokens, symbolIcon } from './layerProperties.js'
import type { AcceptedFeature, StyleState } from './styleState.js'
import type { Point } from './ShapeBuilder.js'
import type { CompiledStyleLayer, StyleEvaluation, StyleFeature } from './styleLayers.js'
import { scaleGeometry } from './tileGeometry.js'
import { shareFeatures, sourceLayerOf } from './sharedFeatures.js'
import type { VectorTileFeatureLike, VectorTileLayerLike, VectorTileLike } from './tileProviders.js'
import { TILE_EXTENT, type FeatureState, type TileRequest } from './types.js'

/** A feature of a symbol layer whose label a tile may place. */
export interface SymbolCandidate {
  layer: CompiledStyleLayer
  feature: StyleFeature
  /** Where the feature is in the tile, to read it again when a query hits its label. */
  sourceLayer: string
  featureIndex: number
  state: FeatureState
  type: VectorTileFeatureLike['type']
  geometry: Point[][]
  /** The text as the style gives it, in reading order: the label's identity and what `getScreenLabels` reports. */
  text: string
  /** The text to draw (Arabic joined, complex-script clusters as local glyphs), empty for an icon alone. */
  sections: TextSection[]
  /** `icon-image`, or null without an icon. */
  iconId: string | null
  sortKey: number
  order: number
}

/** Where a symbol feature sits: in its tile, and among the tile's candidates. */
export interface CandidatePlacement {
  type: VectorTileFeatureLike['type']
  geometry: Point[][]
  zoom: number
  /** The candidate's place among the tile's candidates, which breaks sort ties. */
  order: number
  sourceLayer: string
  featureIndex: number
}

/** A symbol's `text-field` as sections to shape; empty without text. */
const symbolText = (layer: CompiledStyleLayer, feature: StyleFeature, zoom: number): TextSection[] => {
  if (!layer.has('layout', 'text-field')) return []

  const evaluation: StyleEvaluation = { zoom, feature }
  const field = layer.evaluate<Formatted | string | undefined>('layout', 'text-field', evaluation)

  if (field === undefined || field === null) return []

  // Legacy `{token}` strings (not expressions) substitute feature properties, as in MapLibre.
  const tokens = typeof layer.raw('layout', 'text-field') === 'string'
  const formatted = field instanceof Formatted ? field : Formatted.fromString(String(field))

  if (tokens) for (const section of formatted.sections) section.text = resolveTokens(section.text, feature.properties)

  if (formatted.isEmpty()) return []

  const fonts = layer.evaluate<string[]>('layout', 'text-font', evaluation)
  const fontStack = fonts.join(',')
  const transform = layer.evaluate<'none' | 'uppercase' | 'lowercase'>('layout', 'text-transform', evaluation)

  return formatted.sections
    .filter(section => section.text.length > 0)
    .map(section => ({
      text: transform === 'uppercase' ? section.text.toLocaleUpperCase() : transform === 'lowercase' ? section.text.toLocaleLowerCase() : section.text,
      fontStack: section.fontStack ?? fontStack,
      scale: section.scale ?? 1,
    }))
}

/** The label candidate of a feature a symbol layer accepted; null when it has neither text nor icon. */
export const createSymbolCandidate = (
  glyphs: GlyphProvider,
  layer: CompiledStyleLayer,
  { feature, state }: AcceptedFeature,
  { type, geometry, zoom, order, sourceLayer, featureIndex }: CandidatePlacement,
): SymbolCandidate | null => {
  const text = symbolText(layer, feature, zoom)
  const iconId = symbolIcon(layer, feature, zoom)

  if (text.length === 0 && iconId === null) return null

  const sortKey = layer.has('layout', 'symbol-sort-key') ? (layer.evaluate<number | undefined>('layout', 'symbol-sort-key', { zoom, feature }) ?? 0) : 0
  const sections = shapeSectionsForScripts(text, { clusters: glyphs.canDrawLocally() })

  return {
    layer,
    feature,
    sourceLayer,
    featureIndex,
    state,
    type,
    geometry,
    text: text.map(section => section.text).join(''),
    sections,
    iconId,
    sortKey,
    order,
  }
}

/** Whether a layer may lay text out vertically: only those need the vertical punctuation forms. */
const maybeVertical = (layer: CompiledStyleLayer): boolean => {
  return layer.has('layout', 'text-writing-mode') && JSON.stringify(layer.raw('layout', 'text-writing-mode')).includes('vertical')
}

/** Adds the code points a section draws to its font stack's set. */
const addSectionCodePoints = (codePoints: Map<string, Set<number>>, section: TextSection, vertical: boolean): void => {
  let set = codePoints.get(section.fontStack)

  if (set === undefined) codePoints.set(section.fontStack, (set = new Set()))

  for (const character of section.text) set.add(character.codePointAt(0)!)

  for (const codePoint of mirroredCodePoints(section.text)) set.add(codePoint)

  if (vertical) for (const codePoint of verticalFormCodePoints(section.text)) set.add(codePoint)
}

/** Loads the glyphs the candidates' text needs, per font stack. */
export const loadCandidateGlyphs = async (glyphs: GlyphProvider, symbols: readonly SymbolCandidate[]): Promise<void> => {
  const codePoints = new Map<string, Set<number>>()
  const verticalByLayer = new Map<CompiledStyleLayer, boolean>()

  for (const { sections, layer } of symbols) {
    let vertical = verticalByLayer.get(layer)

    if (vertical === undefined) {
      vertical = maybeVertical(layer)
      verticalByLayer.set(layer, vertical)
    }

    for (const section of sections) addSectionCodePoints(codePoints, section, vertical)
  }

  await Promise.all([...codePoints].map(([fontStack, set]) => glyphs.load(fontStack, set)))
}

/** A tile whose screen labels are collected. */
interface SymbolTile {
  tile: VectorTileLike
  request: TileRequest
  /** `shareFeatures` of the label layers. */
  shared: Map<VectorTileLayerLike, VectorTileLayerLike>
}

/** A tile's screen label candidates, and the features whose state change processes the tile again. */
interface ScreenSymbols {
  symbols: SymbolCandidate[]
  rebuildKeys: Set<string>
}

/** Whether a layer's labels face the viewer in this tile: a visible `symbol` layer of the source, drawn by the library. */
const isScreenSymbolLayerOf = (layer: CompiledStyleLayer, sourceId: string, zoom: number): boolean => {
  return layer.source === sourceId && layer.type === 'symbol' && layer.custom === null && layer.isVisibleAtZoom(zoom)
}

/** Adds the candidates of one screen symbol layer to `found`. */
const addLayerCandidates = (style: StyleState, layer: CompiledStyleLayer, { tile, request, shared }: SymbolTile, found: ScreenSymbols): void => {
  const { sourceId, zoom } = request
  const { symbols, rebuildKeys } = found
  const layerName = style.layerNameOf(layer)
  const tileLayer = sourceLayerOf(style, tile, layer)

  if (tileLayer === undefined) return

  const sourceLayer = shared.get(tileLayer) ?? tileLayer
  const factor = TILE_EXTENT / sourceLayer.extent
  const featureSource = style.featureSource(sourceId, layer, layerName)

  for (let index = 0; index < sourceLayer.length; index++) {
    const vectorFeature = sourceLayer.feature(index)
    const accepted = style.acceptFeature(layer, vectorFeature, zoom, featureSource)

    if (accepted === null) continue

    // Text paint is baked in the tile: a state change processes it again.
    if (accepted.key !== undefined) rebuildKeys.add(accepted.key)

    const placement = {
      type: vectorFeature.type,
      geometry: scaleGeometry(vectorFeature.loadGeometry(), factor),
      zoom,
      order: symbols.length,
      sourceLayer: layerName!,
      featureIndex: index,
    }
    const candidate = createSymbolCandidate(style.glyphs, layer, accepted, placement)

    if (candidate !== null) symbols.push(candidate)
  }
}

/** The label candidates of a tile's labels that face the viewer, and the features whose state change processes it again. */
export const collectScreenSymbols = (style: StyleState, tile: VectorTileLike, request: TileRequest): ScreenSymbols => {
  const found: ScreenSymbols = { symbols: [], rebuildKeys: new Set() }
  const layers = style.layers.filter(layer => isScreenSymbolLayerOf(layer, request.sourceId, request.zoom))
  const symbolTile: SymbolTile = { tile, request, shared: shareFeatures(style, tile, layers) }

  for (const layer of layers) addLayerCandidates(style, layer, symbolTile, found)

  return found
}
