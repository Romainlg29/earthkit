import { geometryBounds } from '../mapStyleOverlaySupport.js'
import type { MercatorPoint, QueryTile } from '../worker/types.js'
import type { ExtrusionTile } from './extrusionTiles.js'

/**
 * The drawn building tiles under a feature query's geometry (normalised Web Mercator), for their `fill-extrusion` layers
 * alone: the camera chooses them, so their zoom, and the ids of their buildings, may not be those of the ground there.
 */
const buildingQueryTiles = (tiles: Iterable<ExtrusionTile>, geometry: readonly MercatorPoint[]): QueryTile[] => {
  const { minimumX, minimumY, maximumX, maximumY } = geometryBounds(geometry)
  const found: QueryTile[] = []

  for (const { drawn, extrusions, request } of tiles) {
    const scale = 2 ** request.z

    if (!drawn || extrusions === null || (1 - maximumY) * scale > request.y + 1 || (1 - minimumY) * scale < request.y) continue

    // Geometry next to the antimeridian is unwrapped: the tile's copy there answers.
    for (let copy = Math.floor(minimumX); copy <= Math.floor(maximumX); copy++) {
      const column = request.x + copy * scale

      if (minimumX * scale <= column + 1 && maximumX * scale >= column) found.push({ ...request, column, labelsOnly: false, buildings: 'only' })
    }
  }

  return found
}

/**
 * The tiles a feature query reads: the ground's as they are when buildings are draped (`extrusions` null), else without
 * their buildings, which the standing ones answer for.
 */
export const queryTilesWithBuildings = (
  ground: QueryTile[],
  extrusions: { heldTiles: Iterable<ExtrusionTile> } | null,
  geometry: readonly MercatorPoint[],
): QueryTile[] => {
  if (extrusions === null) return ground

  return [...ground.map((tile): QueryTile => ({ ...tile, buildings: 'none' })), ...buildingQueryTiles(extrusions.heldTiles, geometry)]
}
