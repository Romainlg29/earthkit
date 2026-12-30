import type { TerrainShadingSet } from './terrainMaterialSlots.js'

/**
 * Options of `ImageOverlayPlugin`: its overlays, tile texture size and composition budget.
 */
export interface ImageOverlayPluginOptions {
  /** Overlays to start with. More can be added with `addOverlay`. Default: none. */
  overlays?: object[]
  /** Size of each terrain tile's composed overlay texture, in pixels. Default: 256. */
  resolutionPixels?: number
  /** Split terrain tiles along imagery tile boundaries when imagery has more detail. Default: true. */
  enableTileSplitting?: boolean
  /** Main-thread time GPU composition may spend per frame, in milliseconds. Default: 2. */
  compositionBudgetMilliseconds?: number
  /** The terrain's shadings (plugins), handed to every tile material it wraps, split tiles' clones included. Default: none. */
  shadings?: TerrainShadingSet | null
  /**
   * Starts the worker that splits terrain tiles for their imagery's detail; null splits them on the main thread. Default:
   * `createTileSplitWorker`, for bundlers that follow `new Worker(new URL(…, import.meta.url))`.
   */
  createTileSplitWorker?: (() => Worker) | null
}
