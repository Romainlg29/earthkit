import type { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import type { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'

import type { AttributionInput } from '../attribution.js'
import type { GeographicTuple } from '../geographicTuple.js'
import type { Tileset } from '../Tileset.js'
import type { TilesetMaterialCallback } from './TilesetMaterialsPlugin.js'

/** A tile or the tileset's root that did not load. */
export interface TilesetLoadError {
  error: Error
  /** What failed to load. */
  url: string
}

/**
 * How a `Tileset` is loaded, placed and drawn.
 */
export interface TilesetOptions {
  /** The `tileset.json` to load. Leave it out when a plugin of `createPlugins` gives it (Cesium ion). */
  url?: string
  /**
   * 3DTilesRenderer plugins for this tileset, made once: authentication (`CesiumIonAuthPlugin`,
   * `GoogleCloudAuthPlugin`), or your own.
   */
  createPlugins?: () => readonly object[]
  /** Options of every `fetch`: headers, credentials. */
  fetchOptions?: RequestInit
  /** Screen-space error in pixels a tile may show before its finer tiles load: lower is sharper. Default: 16. */
  errorTargetPixels?: number
  /** GPU memory for the tileset's geometry, textures and splats, in bytes, apart from the terrain's. Default: 300 MB. */
  memoryBudgetBytes?: number
  /** Cross-fade tiles as they swap level of detail. Splats swap at once. Default: true. */
  fade?: boolean
  /** Decodes Draco-compressed tiles. Yours to configure and dispose; shared by any number of tilesets. */
  dracoLoader?: DRACOLoader
  /** Decodes KTX2 textures (call its `detectSupport` first). Yours to dispose. */
  ktx2Loader?: KTX2Loader
  /** Decodes Meshopt-compressed tiles: `MeshoptDecoder` of `three/addons/libs/meshopt_decoder.module.js`. */
  meshoptDecoder?: unknown
  /** Starts the worker that decodes Gaussian splats; null decodes on the main thread. Default: `createSplatWorker`. */
  createSplatWorker?: (() => Worker) | null
  /**
   * Where the tileset stands. One in coordinates of its own (a splat or photogrammetry capture; x east, y north, z up)
   * needs it: its origin goes there. One already on the Earth is moved so the middle of its foot stands there.
   */
  position?: GeographicTuple | null
  /** Turns the tileset clockwise from north, in degrees. Default: 0. */
  headingDegrees?: number
  /** Raises the tileset, for data whose heights are above sea level and not the ellipsoid. Default: 0. */
  heightOffsetMeters?: number
  /** Changes or replaces each tile's material as it loads. */
  material?: TilesetMaterialCallback
  /** Size of the points of a point cloud, in CSS pixels. Default: 3. */
  pointSizePixels?: number
  /**
   * Whether it counts as ground: the camera stays above it, and the pointer, `earth.unproject`, drawing, measuring and
   * anchors at `'terrain'` height meet it as they meet the terrain. Default: true.
   */
  ground?: boolean
  /** Credits, shown with those the tileset's plugins report. */
  attribution?: AttributionInput
  /** Called when the tileset's root has loaded, so its place and `getBounds()` are known. */
  onLoad?: (tileset: Tileset) => void
  /** Called for each tile that fails to load, in place of the message that says how to fix it (3DTilesRenderer logs each too). */
  onError?: (error: TilesetLoadError) => void
}
