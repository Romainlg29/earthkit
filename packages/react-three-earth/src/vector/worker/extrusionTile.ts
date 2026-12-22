import { classifyRings } from '@maplibre/maplibre-gl-style-spec'

import { WGS84_SEMI_MAJOR_AXIS_METERS } from '../../core/geodesy.js'
import { mercatorRowToLatitude } from '../../view/webMercatorShared.js'
import { ExtrusionBuilder, extrusionMeshByteLength } from './extrusions.js'
import type { AcceptedFeatureSource, StyleState } from './styleState.js'
import type { Point } from './ShapeBuilder.js'
import type { CompiledStyleLayer, StyleEvaluation } from './styleLayers.js'
import { scaleGeometry } from './tileGeometry.js'
import type { VectorTileFeatureLike, VectorTileLike } from './tileProviders.js'
import { TILE_EXTENT, TILE_SIZE_PIXELS, type TileBucket, type TileRequest } from './types.js'

/** One layer of a tile's buildings being built. */
interface ExtrusionLayer {
  builder: ExtrusionBuilder
  layer: CompiledStyleLayer
  zoom: number
  factor: number
  /** Buildings lower than this keep only their roof: from a tile drawn this far away their walls are a few pixels. */
  roofOnlyBelowMeters: number
  featureSource: AcceptedFeatureSource
  rebuildKeys: Set<string>
}

/**
 * Height of the walls left out in tiles read deeper than they are drawn at, in CSS pixels at the zoom they are drawn at.
 * At 3 low blocks lose the shaded sides that tell them from the ground, and it saves only 0.4 ms more than 2 (Mac M4).
 */
const ROOF_ONLY_PIXELS = 2
const EARTH_CIRCUMFERENCE_METERS = 2 * Math.PI * WGS84_SEMI_MAJOR_AXIS_METERS

/**
 * The height below which a tile's buildings keep only their roof, in metres: 0 (none) unless the tile is read deeper
 * than it is drawn at (`collectDataTiles`), where a skyline has tens of thousands of small walls.
 */
const roofOnlyHeightMeters = ({ y, z, zoom }: TileRequest): number => {
  if (zoom >= z) return 0

  const metersPerPixel = (EARTH_CIRCUMFERENCE_METERS * Math.cos(mercatorRowToLatitude((y + 0.5) / 2 ** z))) / (TILE_SIZE_PIXELS * 2 ** zoom)

  return ROOF_ONLY_PIXELS * metersPerPixel
}

/** A height property at an evaluation, never below the ground. */
const meters = (layer: CompiledStyleLayer, name: string, evaluation: StyleEvaluation): number => {
  return Math.max(0, layer.evaluate<number>('paint', name, evaluation))
}

const addBuilding = (style: StyleState, building: ExtrusionLayer, vectorFeature: VectorTileFeatureLike): void => {
  const { builder, layer, zoom } = building

  if (vectorFeature.type !== 3) return

  const accepted = style.acceptFeature(layer, vectorFeature, zoom, building.featureSource)

  if (accepted === null) return

  const { feature, key, state: featureState } = accepted

  if (key !== undefined) building.rebuildKeys.add(key)

  const evaluation: StyleEvaluation = { zoom, feature, featureState }
  const nextZoomEvaluation: StyleEvaluation = { zoom: zoom + 1, feature, featureState }
  const color = layer.evaluateColor('fill-extrusion-color', evaluation)

  if (color[3] === 0) return

  const heightMeters = meters(layer, 'fill-extrusion-height', evaluation)
  const nextZoomHeightMeters = meters(layer, 'fill-extrusion-height', nextZoomEvaluation)
  // The base never rises above the roof (MapLibre).
  const baseMeters = Math.min(heightMeters, meters(layer, 'fill-extrusion-base', evaluation))
  const nextZoomBaseMeters = Math.min(nextZoomHeightMeters, meters(layer, 'fill-extrusion-base', nextZoomEvaluation))

  // Flat at both zooms: a roof on the ground would fight with it.
  if (heightMeters <= baseMeters && nextZoomHeightMeters <= nextZoomBaseMeters) return

  const polygons = classifyRings(scaleGeometry(vectorFeature.loadGeometry(), building.factor) as never, 500) as unknown as Point[][][]

  const tallestMeters = Math.max(heightMeters - baseMeters, nextZoomHeightMeters - nextZoomBaseMeters)

  builder.addBuilding(polygons, {
    baseMeters,
    heightMeters,
    nextZoomBaseMeters,
    nextZoomHeightMeters,
    color,
    verticalGradient: layer.evaluate<boolean>('paint', 'fill-extrusion-vertical-gradient', { zoom }),
    walls: tallestMeters >= building.roofOnlyBelowMeters,
  })
}

/** Whether a layer stands in 3D in this tile: a visible `fill-extrusion` layer of the source, drawn by the library. */
const isExtrusionLayerOf = (layer: CompiledStyleLayer, sourceId: string, zoom: number): boolean => {
  return layer.source === sourceId && layer.type === 'fill-extrusion' && layer.custom === null && layer.isVisibleAtZoom(zoom)
}

/**
 * The buildings of a tile (`fill-extrusion` layers standing in 3D): walls and roofs with heights at the request's
 * zoom and one deeper. Feature-state is baked: a state change processes the tile again.
 */
export const processExtrusionTile = (style: StyleState, tile: VectorTileLike, request: TileRequest, empty: TileBucket): TileBucket => {
  const { sourceId, x, y, z, zoom } = request
  const builder = new ExtrusionBuilder({ x, y, z })
  const rebuildKeys = new Set<string>()

  for (const layer of style.layers) {
    if (!isExtrusionLayerOf(layer, sourceId, zoom)) continue

    const layerName = style.layerNameOf(layer)
    const sourceLayer = layerName === undefined ? undefined : tile.layers[layerName]

    if (sourceLayer === undefined) continue

    const opacity = layer.evaluate<number>('paint', 'fill-extrusion-opacity', { zoom })
    const nextZoomOpacity = layer.evaluate<number>('paint', 'fill-extrusion-opacity', { zoom: zoom + 1 })

    if (opacity <= 0 && nextZoomOpacity <= 0) continue

    builder.beginLayer(layer.id, layer.index, opacity, nextZoomOpacity)
    const building: ExtrusionLayer = {
      builder,
      layer,
      zoom,
      factor: TILE_EXTENT / sourceLayer.extent,
      roofOnlyBelowMeters: roofOnlyHeightMeters(request),
      featureSource: style.featureSource(sourceId, layer, layerName),
      rebuildKeys,
    }

    for (let index = 0; index < sourceLayer.length; index++) addBuilding(style, building, sourceLayer.feature(index))
  }

  const mesh = builder.build()

  if (mesh === null) return { ...empty, rebuildFeatureKeys: [...rebuildKeys] }

  return { ...empty, extrusions: mesh, rebuildFeatureKeys: [...rebuildKeys], byteLength: extrusionMeshByteLength(mesh) }
}
