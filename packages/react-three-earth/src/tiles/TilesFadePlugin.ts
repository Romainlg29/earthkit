// Adapted from takram three-geospatial (MIT, (c) 2024 Shota Matsuda), storybook-webgpu at b012ad06.
import { TilesFadePlugin as TilesFadePluginBase } from '3d-tiles-renderer/three/plugins'

import { prepareNodeMaterialFades, type FadeMaterialManager } from './FadeMaterialManager.js'

/**
 * 3DTilesRenderer's `TilesFadePlugin`, with the dithered fade written in TSL for node materials.
 *
 * @example
 * ```ts
 * import { EarthTilesRenderer, TilesFadePlugin } from '@earthkit/globe/tiles'
 *
 * declare const tiles: EarthTilesRenderer
 *
 * // New tiles dither in instead of popping.
 * tiles.registerPlugin(new TilesFadePlugin())
 * ```
 */
export class TilesFadePlugin extends TilesFadePluginBase {
  declare protected _fadeMaterialManager: FadeMaterialManager

  constructor(...args: ConstructorParameters<typeof TilesFadePluginBase>) {
    super(...args)
    prepareNodeMaterialFades(this._fadeMaterialManager)
  }
}
