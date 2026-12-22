import { geometryBounds } from '../mapStyleOverlaySupport.js'
import type { MapStyleSummary, MercatorPoint, QueryTile } from '../worker/types.js'
import { DETAILED_BUILDINGS_ZOOM } from './extrusionTiles.js'

/**
 * The tiles a feature query reads with buildings standing in 3D: where the ground is drawn one zoom short of single
 * buildings, they are looked up in the tile's children they are drawn from, whose ids are not those of its merged blocks.
 * With no `summary`, buildings are draped: the tiles as they are.
 */
export const splitBuildingQueryTiles = (tiles: QueryTile[], summary: MapStyleSummary | null, geometry: readonly MercatorPoint[]): QueryTile[] => {
  if (summary === null) return tiles

  const z = DETAILED_BUILDINGS_ZOOM
  const scale = 2 ** z
  const { minimumX, minimumY, maximumX, maximumY } = geometryBounds(geometry)
  const isUnder = ({ column, y }: QueryTile): boolean => {
    return minimumX * scale <= column + 1 && maximumX * scale >= column && (1 - maximumY) * scale <= y + 1 && (1 - minimumY) * scale >= y
  }

  return tiles.flatMap((tile): QueryTile[] => {
    if (tile.labelsOnly || tile.z + 1 !== z || (summary.sources.find(source => source.id === tile.sourceId)?.maximumZoom ?? 0) < z) return [tile]

    const children = [0, 1, 2, 3].map((child): QueryTile => {
      const right = child % 2
      const down = child >> 1

      return { ...tile, x: tile.x * 2 + right, y: tile.y * 2 + down, z, column: tile.column * 2 + right, buildings: 'only' }
    })

    return [{ ...tile, buildings: 'none' }, ...children.filter(child => isUnder(child))]
  })
}
