import { classifyRings } from '@maplibre/maplibre-gl-style-spec'

import { ExtrusionBuilder, extrusionMeshByteLength } from './extrusions.js'
import type { AcceptedFeatureSource, ProcessorState } from './processorState.js'
import type { Point } from './ShapeBuilder.js'
import type { CompiledStyleLayer, StyleEvaluation } from './styleLayers.js'
import { scaleGeometry } from './tileGeometry.js'
import type { VectorTileFeatureLike, VectorTileLike } from './tileProviders.js'
import { TILE_EXTENT, type TileBucket, type TileRequest } from './types.js'

/** One layer of a tile's buildings being built. */
interface ExtrusionLayer {
  builder: ExtrusionBuilder
  layer: CompiledStyleLayer
  zoom: number
  factor: number
  featureSource: AcceptedFeatureSource
  rebuildKeys: Set<string>
}

/** A height property at an evaluation, never below the ground. */
const meters = (layer: CompiledStyleLayer, name: string, evaluation: StyleEvaluation): number => {
  return Math.max(0, layer.evaluate<number>('paint', name, evaluation))
}

const addBuilding = (state: ProcessorState, building: ExtrusionLayer, vectorFeature: VectorTileFeatureLike): void => {
  const { builder, layer, zoom } = building

  if (vectorFeature.type !== 3) return

  const accepted = state.acceptFeature(layer, vectorFeature, zoom, building.featureSource)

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

  builder.addBuilding(polygons, {
    baseMeters,
    heightMeters,
    nextZoomBaseMeters,
    nextZoomHeightMeters,
    color,
    verticalGradient: layer.evaluate<boolean>('paint', 'fill-extrusion-vertical-gradient', { zoom }),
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
export const processExtrusionTile = (state: ProcessorState, tile: VectorTileLike, request: TileRequest, empty: TileBucket): TileBucket => {
  const { sourceId, x, y, z, zoom } = request
  const builder = new ExtrusionBuilder({ x, y, z })
  const rebuildKeys = new Set<string>()

  for (const layer of state.layers) {
    if (!isExtrusionLayerOf(layer, sourceId, zoom)) continue

    const layerName = state.layerNameOf(layer)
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
      featureSource: state.featureSource(sourceId, layer, layerName),
      rebuildKeys,
    }

    for (let index = 0; index < sourceLayer.length; index++) addBuilding(state, building, sourceLayer.feature(index))
  }

  const mesh = builder.build()

  if (mesh === null) return { ...empty, rebuildFeatureKeys: [...rebuildKeys] }

  return { ...empty, extrusions: mesh, rebuildFeatureKeys: [...rebuildKeys], byteLength: extrusionMeshByteLength(mesh) }
}
