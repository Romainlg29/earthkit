import { createCustomLayerBuilder, type CustomLayerBuilder } from './customLayers.js'
import { layoutDrapedLabels, type PlacedLabel } from './drapedLabels.js'
import { bucketKeyOf, tileSerial, type FeatureQueries } from './featureQueries.js'
import { shapeSortKeyProperty } from './layerProperties.js'
import type { AcceptedFeature, AcceptedFeatureSource, StyleState } from './styleState.js'
import { pointsOf, type ShapeGeometry } from './flatRings.js'
import { ShapeBuilder } from './ShapeBuilder.js'
import { MAXIMUM_POLYGON_RINGS, type ShapeLayers, type ShapeTile } from './shapeLayers.js'
import { createSymbolCandidate, type SymbolCandidate } from './symbolCandidates.js'
import type { CompiledStyleLayer } from './styleLayers.js'
import { scaleGeometry, tileUnitsPerPixel } from './tileGeometry.js'
import { shareFeatures, sourceLayerOf } from './sharedFeatures.js'
import type { VectorTileFeatureLike, VectorTileLayerLike, VectorTileLike } from './tileProviders.js'
import { TILE_EXTENT, TILE_SIZE_PIXELS, type CustomLayerMesh, type ShapeMesh, type TextMesh, type TileBucket, type TileRequest } from './types.js'

/** The processor's parts a draped tile is built with. */
export interface DrapedTileContext {
  style: StyleState
  shapes: ShapeLayers
  queries: FeatureQueries
}

/** One draped tile to build: the decoded tile, the request, and the bucket it starts from. */
export interface DrapedTileJob {
  tile: VectorTileLike
  request: TileRequest
  /** The empty bucket, stamped with the feature-state version the tile started at. */
  empty: TileBucket
  signal?: AbortSignal
}

/** A shape whose layer orders its features by a sort key: drawn once the layer's features are all read. */
interface SortedShape {
  sortKey: number
  accepted: AcceptedFeature
  geometry: ShapeGeometry
}

/** What a draped tile gathers from its layers before it is built. */
interface DrapedTile {
  job: DrapedTileJob
  shapeTile: ShapeTile
  symbols: SymbolCandidate[]
  customBuilders: CustomLayerBuilder[]
  sorted: SortedShape[]
  /** `shareFeatures` of the layers drawn. */
  shared: Map<VectorTileLayerLike, VectorTileLayerLike>
}

/** One style layer read from one layer of the tile. */
interface LayerPass {
  layer: CompiledStyleLayer
  sourceLayer: VectorTileLayerLike
  layerName: string
  factor: number
  custom: CustomLayerBuilder | null
  featureSource: AcceptedFeatureSource
  /** `fill-sort-key`, `line-sort-key` or `circle-sort-key` when the layer has one. */
  sortKeyProperty: string | null
  /** Whether `ShapeLayers` draws the layer: not a label nor a custom layer. */
  drawsShapes: boolean
}

/** Whether a style layer draws draped in this tile (and not standing in 3D or facing the viewer instead). */
const drawsDraped = ({ style }: DrapedTileContext, layer: CompiledStyleLayer, request: TileRequest): boolean => {
  if (layer.source !== request.sourceId || layer.type === 'background' || !layer.isVisibleAtZoom(request.zoom)) return false

  // Stands in 3D instead: built by `processExtrusionTile`.
  if (layer.type === 'fill-extrusion' && layer.custom === null && style.options.extrusions === true) return false

  // Faces the viewer instead: laid out by `processSymbolTile`, so no candidate, glyph or evaluation here.
  return !(layer.type === 'symbol' && layer.custom === null && style.options.screenSymbols === true)
}

/** The feature's shape in tile units, as flat numbers where its tile has them. */
const shapeGeometry = (feature: VectorTileFeatureLike, { factor }: LayerPass): ShapeGeometry => {
  if (feature.flatRings === undefined || factor !== 1) return scaleGeometry(feature.loadGeometry(), factor)

  const rings = feature.flatRings()

  // Past the limit a polygon loses its smallest rings, which only `classifyRings` does, on points
  return feature.type === 3 && rings.end - rings.first > MAXIMUM_POLYGON_RINGS ? pointsOf(rings) : rings
}

const addShape = ({ shapes }: DrapedTileContext, draped: DrapedTile, pass: LayerPass, shape: Omit<SortedShape, 'sortKey'>): void => {
  const { layer, sortKeyProperty } = pass
  const { accepted, geometry } = shape
  const { shapeTile } = draped

  if (sortKeyProperty === null) {
    shapes.add(shapeTile, layer, accepted, geometry)

    return
  }

  const sortKey = layer.evaluate<number | undefined>('layout', sortKeyProperty, { zoom: shapeTile.zoom, feature: accepted.feature }) ?? 0

  draped.sorted.push({ ...shape, sortKey })
}

const addFeature = (context: DrapedTileContext, draped: DrapedTile, pass: LayerPass, index: number): void => {
  const { layer, custom } = pass
  const { shapeTile } = draped
  const { zoom } = shapeTile
  const vectorFeature = pass.sourceLayer.feature(index)

  // A fill's reach is the same whatever the feature: one outside is not even filtered
  if (context.shapes.isOutsideTile(shapeTile, pass, vectorFeature, null)) return

  const accepted = context.style.acceptFeature(layer, vectorFeature, zoom, pass.featureSource)

  if (accepted === null) return

  const { feature, key, state } = accepted

  if (key !== undefined && layer.featureStateDependence === 'geometry') shapeTile.uses.rebuildKeys.add(key)

  // After the key above: a state that widens a line builds the tile again
  if (context.shapes.isOutsideTile(shapeTile, pass, vectorFeature, accepted)) return

  if (pass.drawsShapes) {
    addShape(context, draped, pass, { accepted, geometry: shapeGeometry(vectorFeature, pass) })

    return
  }

  const geometry = scaleGeometry(vectorFeature.loadGeometry(), pass.factor)

  if (custom !== null) custom.addFeature(feature, state, geometry)
  else if (layer.type === 'symbol') {
    const placement = { type: vectorFeature.type, geometry, zoom, order: draped.symbols.length, sourceLayer: pass.layerName, featureIndex: index }
    const candidate = createSymbolCandidate(context.style.glyphs, layer, accepted, placement)

    if (candidate !== null) draped.symbols.push(candidate)
  }
}

const addLayer = (context: DrapedTileContext, draped: DrapedTile, layer: CompiledStyleLayer): void => {
  const { tile, request } = draped.job
  const layerName = context.style.layerNameOf(layer)
  const sourceLayer = sourceLayerOf(context.style, tile, layer)

  if (sourceLayer === undefined) return

  const { x, y, z, zoom, sourceId } = request
  const customType = layer.custom === null ? undefined : context.style.layerTypes.get(layer.type)
  const custom =
    customType === undefined ? null : createCustomLayerBuilder(layer, customType, { zoom, unitsPerPixel: draped.shapeTile.unitsPerPixel, tile: { x, y, z } })

  if (custom !== null) draped.customBuilders.push(custom)

  const factor = TILE_EXTENT / sourceLayer.extent
  const sortKeyProperty = custom === null ? shapeSortKeyProperty(layer) : null
  const drawsShapes = custom === null && layer.type !== 'symbol'
  const pass: LayerPass = {
    layer,
    // A custom layer may change what it is given
    sourceLayer: custom === null ? (draped.shared.get(sourceLayer) ?? sourceLayer) : sourceLayer,
    layerName: layerName!,
    factor,
    custom,
    featureSource: context.style.featureSource(sourceId, layer, layerName),
    sortKeyProperty,
    drawsShapes,
  }

  for (let index = 0; index < sourceLayer.length; index++) addFeature(context, draped, pass, index)

  // `fill-sort-key`, `line-sort-key`, `circle-sort-key`: lower keys draw first, ties in the tile's order (a stable sort).
  if (draped.sorted.length > 0) {
    draped.sorted.sort((first, second) => first.sortKey - second.sortKey)
    for (const shape of draped.sorted) context.shapes.add(draped.shapeTile, layer, shape.accepted, shape.geometry)

    draped.sorted.length = 0
  }
}

const shapeMeshByteLength = (shapeMesh: ShapeMesh | null): number => {
  if (shapeMesh === null) return 0

  const colors = shapeMesh.positions.byteLength + shapeMesh.colors.byteLength + shapeMesh.indices.byteLength + (shapeMesh.colorSlots?.byteLength ?? 0)
  const patterns = shapeMesh.patterns == null ? 0 : shapeMesh.patterns.byteLength + (shapeMesh.patternCoordinates?.byteLength ?? 0)

  return colors + patterns + (shapeMesh.edges?.byteLength ?? 0)
}

const textMeshByteLength = (text: TextMesh | null): number => {
  return text === null ? 0 : text.positions.byteLength * 2 + text.colors.byteLength * 2 + text.haloEdges.byteLength + text.indices.byteLength
}

const customMeshesByteLength = (meshes: readonly CustomLayerMesh[]): number => {
  return meshes.reduce((sum, mesh) => sum + mesh.indices.byteLength + mesh.attributes.reduce((bytes, attribute) => bytes + attribute.array.byteLength, 0), 0)
}

/** Tessellates a tile's draped layers: shapes, labels on the ground and custom layers. */
export const processDrapedTile = async (context: DrapedTileContext, job: DrapedTileJob): Promise<TileBucket> => {
  const { tile, request, empty, signal } = job
  const { x, y, z, zoom } = request
  // The version and layers of this moment: a style change meanwhile replaces `style.layers`, not this list.
  const layers = context.style.layers
  const unitsPerPixel = tileUnitsPerPixel(zoom, z)
  const shapeTile: ShapeTile = {
    shapes: new ShapeBuilder(),
    zoom,
    unitsPerPixel,
    placement: { x, y, tileSizePixels: TILE_SIZE_PIXELS * 2 ** (zoom - z) },
    images: { used: new Set(), missing: new Set() },
    uses: { colorKeys: new Set(), rebuildKeys: new Set() },
  }
  const drawn = layers.filter(layer => drawsDraped(context, layer, request))
  const shared = shareFeatures(
    context.style,
    tile,
    drawn.filter(layer => layer.custom === null),
  )
  const draped: DrapedTile = { job, shapeTile, symbols: [], customBuilders: [], sorted: [], shared }

  for (const layer of drawn) addLayer(context, draped, layer)

  // Before the labels are waited for
  draped.shared.clear()

  const placed: PlacedLabel[] = []
  const screenSymbols = context.style.options.screenSymbols === true
  const text = await layoutDrapedLabels(context.style.glyphs, draped.symbols, { zoom, unitsPerPixel, screenSymbols, signal, placed })

  context.queries.rememberLabels(bucketKeyOf(request), { tileSerial: tileSerial(tile), layers, labels: placed })
  const shapeMesh = shapeTile.shapes.build()
  const customMeshes = draped.customBuilders.flatMap(builder => builder.finish() ?? []) as CustomLayerMesh[]
  const { images, uses } = shapeTile

  return {
    ...empty,
    shapes: shapeMesh,
    text,
    layers: customMeshes,
    images: [...images.used],
    missingImages: [...images.missing],
    featureStateKeys: [...uses.colorKeys],
    rebuildFeatureKeys: [...uses.rebuildKeys],
    byteLength: shapeMeshByteLength(shapeMesh) + textMeshByteLength(text) + customMeshesByteLength(customMeshes),
  }
}
