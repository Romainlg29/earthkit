// Adapted from takram three-geospatial (MIT, (c) 2024 Shota Matsuda), storybook-webgpu at b012ad06.
import type { Tile, TilesRenderer } from '3d-tiles-renderer'
import { TilesFadePlugin as TilesFadePluginBase } from '3d-tiles-renderer/three/plugins'

import { FadeWarmUps, type FadeWarmUpTiles } from './FadeWarmUps.js'
import { prepareNodeMaterialFades, type FadeMaterialManager } from './FadeMaterialManager.js'

/** The parts of 3DTilesRenderer's private `FadeManager` (0.5.4) that the plugin calls. */
interface FadeManager {
  isFading(tile: Tile): boolean
  completeFade(tile: Tile): void
  completeAllFades(): void
}

interface UpdateDispatcher {
  addEventListener(type: 'update-after', listener: () => void): void
  removeEventListener(type: 'update-after', listener: () => void): void
}

interface DisposeDispatcher {
  addEventListener(type: 'dispose-model', listener: (event: { tile: Tile }) => void): void
  removeEventListener(type: 'dispose-model', listener: (event: { tile: Tile }) => void): void
}

/** The plugin hooks 3DTilesRenderer's fade implements and leaves out of its types. */
const inherited = TilesFadePluginBase.prototype as unknown as {
  init(tiles: TilesRenderer): void
  setTileVisible(tile: Tile, visible: boolean): boolean
  dispose(): void
}

/**
 * 3DTilesRenderer's `TilesFadePlugin`, with the dithered fade written in TSL for node materials. The fade's shaders
 * compile in the background once the tiles are on screen; until they are ready, tiles swap without a fade.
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
  declare protected _fadeManager: FadeManager
  declare tiles: TilesRenderer | null
  protected warmUps: FadeWarmUps | null = null
  protected updateListener: (() => void) | null = null
  declare protected _quickFadeTiles: Set<Tile>
  /** Forgets an unloaded tile that upstream kept to finish its fade quickly: it never shows again, so it leaked (3 MB a minute in weather). */
  protected readonly forgetDisposedTile = ({ tile }: { tile: Tile }): void => {
    this._quickFadeTiles.delete(tile)
  }

  constructor(...args: ConstructorParameters<typeof TilesFadePluginBase>) {
    super(...args)
    prepareNodeMaterialFades(this._fadeMaterialManager)
  }

  init(tiles: TilesRenderer): void {
    inherited.init.call(this, tiles)
    const warmUps = new FadeWarmUps(tiles as unknown as FadeWarmUpTiles)

    this.warmUps = warmUps
    this.updateListener = () => warmUps.update()
    ;(tiles as unknown as UpdateDispatcher).addEventListener('update-after', this.updateListener)
    ;(tiles as unknown as DisposeDispatcher).addEventListener('dispose-model', this.forgetDisposedTile)
  }

  /** 3DTilesRenderer calls it as a tile shows or hides: true keeps the tile drawn while it fades. */
  setTileVisible(tile: Tile, visible: boolean): boolean {
    const { warmUps } = this

    if (warmUps === null) return inherited.setTileVisible.call(this, tile, visible)

    const known = visible ? warmUps.show(tile) : warmUps.hide(tile)

    if (known && warmUps.ready) return inherited.setTileVisible.call(this, tile, visible)

    // As 3DTilesRenderer swaps a tile that was out of view.
    if (this._fadeManager.isFading(tile)) this._fadeManager.completeFade(tile)

    return false
  }

  /** Compiles the fade again after the tiles' shaders changed. @internal */
  renewShaders(): void {
    this._fadeManager.completeAllFades()
    this.warmUps?.renew()
  }

  dispose(): void {
    if (this.updateListener !== null) (this.tiles as unknown as UpdateDispatcher).removeEventListener('update-after', this.updateListener)

    ;(this.tiles as unknown as DisposeDispatcher | null)?.removeEventListener('dispose-model', this.forgetDisposedTile)

    this.warmUps?.dispose()
    this.warmUps = null
    this.updateListener = null
    inherited.dispose.call(this)
  }
}
