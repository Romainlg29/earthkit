// The `heatmap` layer type's identity and style properties, and what the main thread needs to colour its layers.
import { latest, type Color } from '@maplibre/maplibre-gl-style-spec'

import type { WorkerAttribute, WorkerLayerGeometry } from '../../plugins/pluginWorker.js'
import type { WorkerLayerTypeDescriptor } from '../../plugins/styleLayerTypes.js'
import type { Growable } from '../worker/Growable.js'
import type { CompiledStyleLayer } from '../worker/styleLayers.js'
import type { HeatmapLayerSummary } from '../worker/types.js'
import { HEATMAP_COLOR_RAMP_SIZE, HEATMAP_MAXIMUM_REACH_PIXELS, heatmapExtentRadii } from './heatmapKernel.js'

export const HEATMAP_LAYER_TYPE = 'heatmap'

/** The descriptor the built-in type has in the worker (never posted: the worker always has it). */
export const HEATMAP_DESCRIPTOR: WorkerLayerTypeDescriptor = {
  type: HEATMAP_LAYER_TYPE,
  paint: {},
  layout: {},
  geometry: null,
  module: null,
  maximumReachPixels: HEATMAP_MAXIMUM_REACH_PIXELS,
  revision: 0,
}

const specification = latest as unknown as Record<string, Record<string, never>>

/** The style specification's heatmap properties. */
export const HEATMAP_SPECIFICATIONS = {
  paint: specification.paint_heatmap ?? {},
  layout: specification.layout_heatmap ?? {},
}

/** The kernel quads of one tile's heatmap points, four vertices each. */
export interface HeatmapQuads {
  readonly positions: Growable<Float32Array>
  readonly centers: Growable<Float32Array>
  readonly weights: Growable<Float32Array>
  readonly radii: Growable<Float32Array>
}

/** One vertex attribute of a tile's mesh, as the worker posts it. */
const quadAttribute = (values: Growable<Float32Array>, itemSize: WorkerAttribute['itemSize']): WorkerAttribute => ({ array: values.toArray(), itemSize })

/** A tile's mesh: one object per tile, structured-cloned to the main thread. */
const quadsGeometry = ({ positions, centers, weights, radii }: HeatmapQuads, indices: Uint16Array | Uint32Array): WorkerLayerGeometry => ({
  attributes: {
    position: quadAttribute(positions, 2),
    heatmapCenter: quadAttribute(centers, 2),
    heatmapWeight: quadAttribute(weights, 1),
    heatmapRadius: quadAttribute(radii, 1),
  },
  indices,
})

/**
 * The mesh of a tile's kernel quads, or null when it has none.
 *
 * @hot
 */
export const heatmapGeometry = (quads: HeatmapQuads): WorkerLayerGeometry | null => {
  const quadCount = quads.positions.length / 8

  if (quadCount === 0) return null

  const indices = quadCount * 4 > 65_535 ? new Uint32Array(quadCount * 6) : new Uint16Array(quadCount * 6)

  for (let quad = 0; quad < quadCount; quad++) {
    const vertex = quad * 4
    const offset = quad * 6

    indices[offset] = vertex
    indices[offset + 1] = vertex + 1
    indices[offset + 2] = vertex + 2
    indices[offset + 3] = vertex
    indices[offset + 4] = vertex + 2
    indices[offset + 5] = vertex + 3
  }

  return quadsGeometry(quads, indices)
}

/**
 * What the main thread needs of a heatmap layer to colour it: its `heatmap-color` ramp (premultiplied RGBA bytes,
 * sRGB, densities 0 to 1), and its zoom-only paint per integer zoom.
 */
export const summarizeHeatmapLayer = (layer: CompiledStyleLayer, maximumZoom: number): HeatmapLayerSummary => {
  const colorRamp = new Uint8Array(HEATMAP_COLOR_RAMP_SIZE * 4)
  const byte = (value: number) => Math.round(Math.min(Math.max(value, 0), 1) * 255)

  for (let index = 0; index < HEATMAP_COLOR_RAMP_SIZE; index++) {
    // The style specification's colours are premultiplied already.
    const color = layer.evaluateWithGlobals<Color | undefined>('paint', 'heatmap-color', { zoom: 0, heatmapDensity: index / (HEATMAP_COLOR_RAMP_SIZE - 1) })

    if (color !== undefined) colorRamp.set([byte(color.r), byte(color.g), byte(color.b), byte(color.a)], index * 4)
  }

  const zooms = Array.from({ length: maximumZoom + 1 }, (_value, zoom) => zoom)
  // A radius or weight read from the features could be anything: those layers reach as far as the region ring.
  const featureDependent = layer.isFeatureDependent('paint', 'heatmap-radius') || layer.isFeatureDependent('paint', 'heatmap-weight')
  const reachAt = (zoom: number) => {
    if (featureDependent) return HEATMAP_MAXIMUM_REACH_PIXELS

    const weightTimesIntensity =
      layer.evaluate<number>('paint', 'heatmap-weight', { zoom }) * Math.max(layer.evaluate<number>('paint', 'heatmap-intensity', { zoom }), 0)

    return Math.min(layer.evaluate<number>('paint', 'heatmap-radius', { zoom }) * heatmapExtentRadii(weightTimesIntensity), HEATMAP_MAXIMUM_REACH_PIXELS)
  }

  return {
    id: layer.id,
    colorRamp,
    opacityByZoom: zooms.map(zoom => layer.evaluate<number>('paint', 'heatmap-opacity', { zoom })),
    intensityByZoom: zooms.map(zoom => layer.evaluate<number>('paint', 'heatmap-intensity', { zoom })),
    reachPixelsByZoom: zooms.map(zoom => reachAt(zoom)),
  }
}
