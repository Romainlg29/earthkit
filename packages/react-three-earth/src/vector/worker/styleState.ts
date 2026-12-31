import type { LoadedLayerType } from './customLayers.js'
import { featureKey, type FeatureColorTable } from './featureState.js'
import type { Glyph, GlyphProvider } from './glyphs.js'
import type { ImageDecoder, StyleImages } from './sprites.js'
import type { RasterImageDecoder } from '../raster/rasterTiles.js'
import type { StyleDocument } from './styleDocument.js'
import type { CompiledStyleLayer, StyleFeature } from './styleLayers.js'
import type { VectorTileFeatureLike, VectorTileProvider } from './tileProviders.js'
import type { VectorSourceSpecification } from './tileSources.js'
import type { FeatureGeometry, FeatureState, MapStyleProcessorOptions, ResourceAnswer, ResourceRequest, SourceFeature } from './types.js'

/** Hooks for tests and for the worker: Node has neither the network fixtures nor OffscreenCanvas. */
export interface MapStyleProcessorHooks {
  fetch?: typeof fetch
  drawLocalGlyph?: (fontStack: string, codePoint: number) => Glyph | null
  /** Asks the main thread to resolve a request (`transformRequest`, protocols). Without it, URLs are fetched as they are. */
  resolveResource?: (request: ResourceRequest, signal?: AbortSignal) => Promise<ResourceAnswer>
  /** Decodes sprite sheets and elevation tiles to pixels (Node has no `createImageBitmap`). */
  decodeImage?: ImageDecoder
  /** Decodes raster tiles to `ImageBitmap`s (Node has no `createImageBitmap`). */
  decodeRasterImage?: RasterImageDecoder
}

export const NO_STATE: FeatureState = Object.freeze({}) as FeatureState

/** Where the features of a layer take their ids and feature-state keys from. */
export interface AcceptedFeatureSource {
  sourceId: string
  stateLayer: string | undefined
  promotedProperty: string | undefined
}

/** A feature a layer's filter accepted, with its feature-state key and state. */
export interface AcceptedFeature {
  feature: StyleFeature
  key: string | undefined
  state: FeatureState
}

/** A promoted id is usable when it is a number or a string, as in MapLibre. */
const asFeatureId = (value: unknown): string | number | undefined => {
  return typeof value === 'number' || typeof value === 'string' ? value : undefined
}

/** The property `promoteId` names, read alone where the tile can. */
const promotedValue = (feature: VectorTileFeatureLike, name: string): unknown =>
  feature.property === undefined ? feature.properties[name] : feature.property(name)

/** Without the style they came with: it would hold the GeoJSON objects a source has turned into a table. */
export type StyleStateOptions = Omit<MapStyleProcessorOptions, 'style'>

interface StyleStateInputs {
  document: StyleDocument
  options: StyleStateOptions
  hooks: MapStyleProcessorHooks
  glyphs: GlyphProvider
  colorTable: FeatureColorTable
}

/**
 * What a `MapStyleProcessor` and its collaborators (tiles, labels, queries, summary) read: the worker's copy of the
 * style, its compiled layers, the loaded sources and the feature states.
 */
export class StyleState {
  /** The worker's own copy of the style: commands edit it in place. */
  readonly document: StyleDocument
  readonly options: StyleStateOptions
  readonly hooks: MapStyleProcessorHooks
  readonly glyphs: GlyphProvider
  readonly colorTable: FeatureColorTable
  /** Compiled layers in style order. Replaced, never mutated in place, so a tile in progress keeps its list. */
  layers: CompiledStyleLayer[] = []
  /** Custom layer types from plugins, with their worker modules loaded. */
  layerTypes = new Map<string, LoadedLayerType>()
  /** Sprite and runtime images; set by `MapStyleProcessor.load`. */
  images!: StyleImages
  /** The tile providers of the loaded sources (vector tiles, GeoJSON), by source id. */
  readonly fetchers = new Map<string, VectorTileProvider>()
  readonly featureStates = new Map<string, FeatureState>()

  constructor({ document, options, hooks, glyphs, colorTable }: StyleStateInputs) {
    this.document = document
    this.options = options
    this.hooks = hooks
    this.glyphs = glyphs
    this.colorTable = colorTable
  }

  /** The style's specification of a source, undefined when the style has none of that id. */
  source(sourceId: string): VectorSourceSpecification | undefined {
    return this.document.sources[sourceId] as VectorSourceSpecification | undefined
  }

  /** Whether a source gives features: vector and GeoJSON sources, not raster ones. */
  isVectorSource(sourceId: string): boolean {
    const type = (this.document.sources[sourceId] as { type?: string } | undefined)?.type

    return type !== 'raster' && type !== 'raster-dem'
  }

  /** The tile layer a style layer reads: the source's single layer (GeoJSON), or its `source-layer`. */
  layerNameOf(layer: CompiledStyleLayer): string | undefined {
    return (layer.source === undefined ? undefined : this.fetchers.get(layer.source)?.singleLayer) ?? layer.sourceLayer
  }

  /** The source layer feature-state keys use: none for a single-layer (GeoJSON) source. */
  stateLayerOf(sourceId: string, layerName: string): string | undefined {
    return this.fetchers.get(sourceId)?.singleLayer === undefined ? layerName : undefined
  }

  /** The feature's id: its own, or the property `promoteId` names. */
  featureId(sourceId: string, sourceLayer: string, feature: VectorTileFeatureLike): string | number | undefined {
    const promoteId = this.source(sourceId)?.promoteId
    const promoted = typeof promoteId === 'string' ? promoteId : promoteId?.[sourceLayer]

    return promoted === undefined ? feature.id : asFeatureId(feature.properties[promoted])
  }

  /** The state of a feature of a source layer; the empty state without an id. */
  stateOf(sourceId: string, sourceLayer: string, id: string | number | undefined): FeatureState {
    return id === undefined ? NO_STATE : (this.featureStates.get(featureKey(sourceId, this.stateLayerOf(sourceId, sourceLayer), id)) ?? NO_STATE)
  }

  /** A feature of a tile as `querySourceFeatures` and `queryRenderedFeatures` answer it, with its state. */
  toSourceFeature(
    tile: { sourceId: string; x: number; y: number; z: number },
    sourceLayer: string,
    feature: VectorTileFeatureLike,
    id: string | number | undefined,
  ): SourceFeature {
    const state = this.stateOf(tile.sourceId, sourceLayer, id)

    return {
      type: 'Feature',
      id,
      geometry: feature.toGeoJSON(tile.x, tile.y, tile.z).geometry as FeatureGeometry,
      properties: { ...feature.properties },
      source: tile.sourceId,
      sourceLayer,
      state: { ...state },
    }
  }

  /** Where the features a layer reads from a tile layer take their ids and feature-state keys from. */
  featureSource(sourceId: string, layer: CompiledStyleLayer, layerName: string | undefined): AcceptedFeatureSource {
    const promoteId = this.source(sourceId)?.promoteId
    // GeoJSON tiles have one layer, which every layer of the source reads; feature-state keys have no source layer.
    const singleLayer = this.fetchers.get(sourceId)?.singleLayer

    return {
      sourceId,
      stateLayer: singleLayer === undefined ? layer.sourceLayer : undefined,
      promotedProperty: typeof promoteId === 'string' ? promoteId : promoteId?.[layerName!],
    }
  }

  /** The style feature of a vector tile feature, with its feature-state key and state; null when the layer's filter rejects it. */
  acceptFeature(layer: CompiledStyleLayer, vectorFeature: VectorTileFeatureLike, zoom: number, source: AcceptedFeatureSource): AcceptedFeature | null {
    const { sourceId, stateLayer, promotedProperty } = source
    const id = promotedProperty === undefined ? vectorFeature.id : asFeatureId(promotedValue(vectorFeature, promotedProperty))
    const names = layer.propertyNames
    const properties = names === null || vectorFeature.propertiesFor === undefined ? vectorFeature.properties : vectorFeature.propertiesFor(names)
    const feature: StyleFeature = { type: vectorFeature.type, properties, id }

    if (!layer.accepts(zoom, feature)) return null

    const key = layer.featureStateDependence === 'none' || id === undefined ? undefined : featureKey(sourceId, stateLayer, id)
    const state = key === undefined ? NO_STATE : (this.featureStates.get(key) ?? NO_STATE)

    return { feature, key, state }
  }
}
