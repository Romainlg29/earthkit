// The `heatmap` layer type, worker side: a `WorkerLayerType` (a plugin's geometry tier) turning each tile's points into
// kernel quads, drawn into an additive offscreen target and coloured by `heatmap-color` when composited. Its properties
// are the style specification's own, so `heatmap-density` and validation work as in MapLibre.
import type {
  WorkerFeature,
  WorkerLayerType,
  WorkerLayerTypeHost,
  WorkerPoint,
  WorkerTileBuilder,
  WorkerTileBuilderOptions,
} from '../../plugins/pluginWorker.js'
import { Growable } from '../worker/Growable.js'
import { heatmapGeometry, type HeatmapQuads } from './heatmapLayerType.js'
import { heatmapExtentRadii } from './heatmapKernel.js'

/** A quad's corners around its point, x then y. */
const CORNER_OFFSETS = new Int8Array([-1, -1, 1, -1, 1, 1, -1, 1])

const createFloat32Array = (size: number): Float32Array => new Float32Array(size)

/**
 * Per point (every vertex of the feature's geometry, as MapLibre's circle buckets read it): one quad as wide as the
 * kernel reaches, carrying the point, its weight and its radius in pixels. Points in the tile's buffer are left to
 * the neighbouring tile that owns them: densities add up, so a point drawn by two tiles would count twice.
 */
class HeatmapTileBuilder implements WorkerTileBuilder, HeatmapQuads {
  readonly positions = new Growable(createFloat32Array)
  readonly centers = new Growable(createFloat32Array)
  readonly weights = new Growable(createFloat32Array)
  readonly radii = new Growable(createFloat32Array)
  /** The quad's size needs the intensity; the shader multiplies by the intensity at the drawn zoom. */
  protected readonly intensity: number

  constructor(
    protected readonly host: WorkerLayerTypeHost,
    protected readonly options: WorkerTileBuilderOptions,
  ) {
    this.intensity = Math.max(options.layer.evaluate<number>('paint', 'heatmap-intensity', options.zoom), 0)
  }

  addFeature(feature: WorkerFeature, geometry: WorkerPoint[][]): void {
    const { layer, zoom, unitsPerPixel } = this.options
    const weight = layer.evaluate<number>('paint', 'heatmap-weight', zoom, feature)
    const radiusPixels = layer.evaluate<number>('paint', 'heatmap-radius', zoom, feature)

    if (!(weight > 0) || !(radiusPixels > 0)) return

    const extentPixels = this.host.clampReach(radiusPixels * heatmapExtentRadii(weight * this.intensity))

    if (!(extentPixels > 0)) return

    const halfSize = extentPixels * unitsPerPixel

    for (const ring of geometry) for (const point of ring) if (this.host.isInsideTile(point)) this.addPoint(point, weight, radiusPixels, halfSize)
  }

  finish(): ReturnType<WorkerTileBuilder['finish']> {
    return heatmapGeometry(this)
  }

  protected addPoint(point: WorkerPoint, weight: number, radiusPixels: number, halfSize: number): void {
    for (let corner = 0; corner < 4; corner++) {
      this.positions.push2(point.x + CORNER_OFFSETS[corner * 2]! * halfSize, point.y + CORNER_OFFSETS[corner * 2 + 1]! * halfSize)
      this.centers.push2(point.x, point.y)
      this.weights.push1(weight)
      this.radii.push1(radiusPixels)
    }
  }
}

class HeatmapLayerType implements WorkerLayerType {
  constructor(protected readonly host: WorkerLayerTypeHost) {}

  createTileBuilder(options: WorkerTileBuilderOptions): WorkerTileBuilder {
    return new HeatmapTileBuilder(this.host, options)
  }
}

/** The worker side of the built-in `heatmap` layer type. */
export const createHeatmapWorkerLayerType = (host: WorkerLayerTypeHost): WorkerLayerType => {
  return new HeatmapLayerType(host)
}
