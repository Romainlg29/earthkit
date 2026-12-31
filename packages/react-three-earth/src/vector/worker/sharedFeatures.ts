import type { StyleState } from './styleState.js'
import type { CompiledStyleLayer } from './styleLayers.js'
import type { VectorTileFeatureLike, VectorTileLayerLike, VectorTileLike } from './tileProviders.js'

/** A source layer that keeps the features it answers: decoded once for all the style layers of a tile that read it. */
class SharedFeatures implements VectorTileLayerLike {
  readonly extent: number
  readonly length: number
  protected readonly layer: VectorTileLayerLike
  protected readonly features: Array<VectorTileFeatureLike | undefined>

  constructor(layer: VectorTileLayerLike) {
    this.layer = layer
    this.extent = layer.extent
    this.length = layer.length
    this.features = new Array<VectorTileFeatureLike | undefined>(layer.length)
  }

  feature(index: number): VectorTileFeatureLike {
    return (this.features[index] ??= this.layer.feature(index))
  }
}

/** The source layer a style layer reads in a tile; undefined when the tile lacks it. */
export const sourceLayerOf = (style: StyleState, tile: VectorTileLike, layer: CompiledStyleLayer): VectorTileLayerLike | undefined => {
  const name = style.layerNameOf(layer)

  return name === undefined ? undefined : tile.layers[name]
}

/**
 * For each source layer that several of these style layers read, one that decodes a feature once. A source layer read
 * once is left out: keeping its features would only cost memory.
 */
export const shareFeatures = (
  style: StyleState,
  tile: VectorTileLike,
  layers: readonly CompiledStyleLayer[],
): Map<VectorTileLayerLike, VectorTileLayerLike> => {
  const read = new Set<VectorTileLayerLike>()
  const shared = new Map<VectorTileLayerLike, VectorTileLayerLike>()

  for (const layer of layers) {
    const sourceLayer = sourceLayerOf(style, tile, layer)

    if (sourceLayer === undefined) continue

    if (read.has(sourceLayer) && !shared.has(sourceLayer)) shared.set(sourceLayer, new SharedFeatures(sourceLayer))

    read.add(sourceLayer)
  }

  return shared
}
