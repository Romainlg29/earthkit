import type { Tile } from '3d-tiles-renderer'
import { Sphere } from 'three'

import { EarthTilesRenderer, type TileViewError } from '../../tiles/EarthTilesRenderer.js'
import { engineDataOf, type TilesetPlacement } from './TilesetPlacement.js'

/** A tile this wide spans too much of the globe for a region measured from its corners: on the flat map it always refines. */
export const WHOLE_EARTH_RADIUS_METERS = 2_000_000

const sphere = new Sphere()

/** The tiles renderer of a `Tileset`: tiles of any bounding volume are selected on the flat map where the placement draws them. */
export class TilesetRenderer extends EarthTilesRenderer {
  constructor(
    protected readonly placement: TilesetPlacement,
    url?: string,
  ) {
    super(url)
  }

  protected override flatRegionOf(tile: Tile): readonly number[] | undefined {
    return this.placement.regionOf(tile)
  }

  override calculateTileViewError(tile: Tile, target: TileViewError): void {
    if (this.view !== null && this.view.morph > 0) {
      engineDataOf(tile).boundingVolume.getSphere(sphere)
      if (sphere.radius > WHOLE_EARTH_RADIUS_METERS) {
        target.inView = true
        target.error = Infinity
        target.distanceFromCamera = 0

        return
      }
    }

    super.calculateTileViewError(tile, target)
  }
}
