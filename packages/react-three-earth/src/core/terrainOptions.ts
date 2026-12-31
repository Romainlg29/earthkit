import type { MaterialFactory } from '../tiles/TileMaterialReplacementPlugin.js'
import type { TerrainSource } from './sources.js'

/**
 * What a `Terrain` is built from: its source, quality settings and memory budget.
 */
export interface TerrainOptions {
  /** The terrain source. Only the first one is used for now. */
  sources: TerrainSource[]
  /** Screen-space error target in pixels: lower is sharper and loads more. Default: 2 (QuantizedMeshPlugin's recommended setting). */
  errorTargetPixels?: number
  /** GPU memory budget for terrain geometry and imagery, in bytes. Default: 300 MB, sized for phones. */
  memoryBudgetBytes?: number
  /** Cross-fade tiles as they swap level of detail. Default: true. */
  fade?: boolean
  /** Builds each tile's material. Default: an untextured `MeshStandardNodeMaterial`. */
  material?: MaterialFactory
  /**
   * Main-thread time per frame for composing imagery onto terrain tiles on the GPU, in milliseconds. At
   * least one terrain tile is composed per frame regardless. Default: 2.
   */
  imageryCompositionBudgetMilliseconds?: number
  /**
   * Scales the terrain's heights, as MapLibre's terrain `exaggeration`: 1.5 draws mountains half again as high. Applied
   * in the vertex shader, so changing it costs no reload. Controls, `queryTerrainElevation`, `unproject`, labels and
   * anchored elements read the heights as drawn. Default: 1.
   */
  exaggeration?: number
  /**
   * Starts the worker that splits tiles for their imagery's detail once the first view has loaded; null splits them on the
   * main thread. Default: `createTileSplitWorker` (`@earthkit/globe/tiles`), for bundlers that follow
   * `new Worker(new URL(…, import.meta.url))`.
   */
  createTileSplitWorker?: (() => Worker) | null
}
