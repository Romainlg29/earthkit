import { mayTileHoldWater } from './terrainWaterMask.js'

/**
 * Whether a tile on screen may show water, worked out again only when the tiles on screen change (`Terrain.waterInView`).
 *
 * @internal
 */
export class WaterInView {
  protected value = true
  protected readVersion = -1

  /** The answer for `visibleTiles`, as of `version`, which goes up when they change. True without any. @hot */
  read(visibleTiles: ReadonlySet<object>, version: number): boolean {
    if (this.readVersion === version) return this.value

    this.readVersion = version
    this.value = visibleTiles.size === 0
    for (const tile of visibleTiles) {
      if (!mayTileHoldWater(tile)) continue

      this.value = true
      break
    }

    return this.value
  }
}
