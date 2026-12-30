import { boundsToMercatorRectangles, tileOverlaps, type MercatorRectangle } from '../worker/rectangles.js'
import { TILE_SIZE_PIXELS, type MapStyleSourceSummary, type MapStyleSummary, type TileRequest } from '../worker/types.js'
import { bucketKey, ELEVATION_RING_REACH_TILES, type RegionTile } from '../mapStyleOverlaySupport.js'
import type { StyleLayerTypes } from './StyleLayerTypes.js'

/** The tiles of one source a region reads, in tile columns and rows at the source's zoom `z`. */
interface SourceTileWindow {
  source: MapStyleSourceSummary
  level: number
  z: number
  count: number
  fromColumn: number
  toColumn: number
  fromRow: number
  toRow: number
  /** The region's edges in tiles. */
  regionLeft: number
  regionRight: number
  regionTop: number
  regionBottom: number
  /** How far from the region ring tiles are read, in tiles; negative for none. */
  reach: number
  bounds: MercatorRectangle[] | null
}

/** Whether a tile is one the region covers, not one of its ring. */
const insideRegion = (tileWindow: SourceTileWindow, column: number, row: number): boolean => {
  return column >= tileWindow.fromColumn && column <= tileWindow.toColumn && row >= tileWindow.fromRow && row <= tileWindow.toRow
}

/** Whether a ring tile lies further from the region than the window's reach: it is skipped. */
const ringTileOutOfReach = (tileWindow: SourceTileWindow, column: number, row: number): boolean => {
  const gapX = Math.max(column - tileWindow.regionRight, tileWindow.regionLeft - (column + 1), 0)
  const gapY = Math.max(row - tileWindow.regionBottom, tileWindow.regionTop - (row + 1), 0)

  return gapX > tileWindow.reach || gapY > tileWindow.reach
}

/** Adds the window's tiles under the region, or the ring around it (`textOnly`), skipping those outside the source's bounds. */
const addWindowTiles = (tiles: RegionTile[], tileWindow: SourceTileWindow, textOnly: boolean): void => {
  const { source, z, count, fromColumn, toColumn, fromRow, toRow, bounds } = tileWindow
  const type = source.type ?? 'vector'
  const ring = textOnly ? 1 : 0

  for (let column = fromColumn - ring; column <= toColumn + ring; column++) {
    for (let row = Math.max(0, fromRow - ring); row <= Math.min(count - 1, toRow + ring); row++) {
      if (textOnly && (insideRegion(tileWindow, column, row) || ringTileOutOfReach(tileWindow, column, row))) continue

      // Columns wrap at the antimeridian: the same tile can be placed at several columns (low zooms).
      const x = ((column % count) + count) % count

      if (bounds !== null && !tileOverlaps(x, row, z, bounds)) continue

      // A raster tile is the same image at every zoom it is drawn at: one bucket for all of them.
      const request: TileRequest = { sourceId: source.id, x, y: row, z, zoom: type === 'vector' ? tileWindow.level : z }

      tiles.push({ key: bucketKey(request), request, column, textOnly })
    }
  }
}

/**
 * Which tiles of a style's sources a `MapStyleOverlay` region draws: those under it at its zoom, plus a ring of
 * neighbours where draped labels or custom layers cross its edges.
 *
 * @internal
 */
export class RegionTileLayout {
  /** Each raster source's bounds in normalised Web Mercator, by its summary. */
  protected readonly sourceRectangles = new WeakMap<MapStyleSourceSummary, MercatorRectangle[] | null>()

  constructor(protected readonly layerTypes: StyleLayerTypes) {}

  /** The tiles a region at `level` draws with the style `summary` describes. */
  tiles(summary: MapStyleSummary | null, range: readonly number[], level: number): RegionTile[] {
    const tiles: RegionTile[] = []

    for (const source of summary?.sources ?? []) {
      if (!this.sourceDrawnAt(summary, source, level)) continue

      const tileWindow = this.sourceTileWindow(summary, source, range, level)

      if (tileWindow === null) continue

      addWindowTiles(tiles, tileWindow, false)
      if (tileWindow.reach >= 0) addWindowTiles(tiles, tileWindow, true)
    }

    return tiles
  }

  /**
   * The zoom of a source's tiles drawn into a region at `level`: raster tiles of `tileSize` 256 come from one zoom
   * deeper than the 512-pixel map tiles, as in MapLibre. Not clamped to the source's zoom range.
   */
  sourceTileZoom(source: MapStyleSourceSummary, level: number): number {
    return Math.round(level + Math.log2(TILE_SIZE_PIXELS / (source.tileSizePixels ?? TILE_SIZE_PIXELS)))
  }

  /** Whether a source has tiles to draw at a region level: in its zoom range and, for raster sources, a layer drawn there. */
  sourceDrawnAt(summary: MapStyleSummary | null, source: MapStyleSourceSummary, level: number): boolean {
    if (this.sourceTileZoom(source, level) < source.minimumZoom) return false

    if ((source.type ?? 'vector') === 'vector') return true

    const zoom = Math.min(level, 24)

    return (summary?.rasterLayers ?? []).some(layer => layer.source === source.id && layer.paintByZoom[zoom] != null)
  }

  /** The tiles of a source a region covers, and how far around it ring tiles are read; null when it covers none. */
  protected sourceTileWindow(summary: MapStyleSummary | null, source: MapStyleSourceSummary, range: readonly number[], level: number): SourceTileWindow | null {
    const [minimumX = 0, minimumY = 0, maximumX = 0, maximumY = 0] = range
    const z = Math.max(0, Math.min(this.sourceTileZoom(source, level), source.maximumZoom))
    const count = 2 ** z
    const epsilon = 1e-9
    // Rows count from the north; normalised y grows to the north.
    const fromRow = Math.max(0, Math.floor((1 - maximumY) * count + epsilon))
    const toRow = Math.min(count - 1, Math.floor((1 - minimumY) * count - epsilon))

    if (fromRow > toRow) return null

    return {
      source,
      level,
      z,
      count,
      fromColumn: Math.floor(minimumX * count + epsilon),
      toColumn: Math.floor(maximumX * count - epsilon),
      fromRow,
      toRow,
      regionLeft: minimumX * count,
      regionRight: maximumX * count,
      regionTop: (1 - maximumY) * count,
      regionBottom: (1 - minimumY) * count,
      reach: this.ringReach(summary, source, level, z),
      bounds: this.getSourceRectangles(source),
    }
  }

  /**
   * How far ring tiles are read, in tiles of zoom `z`; negative for none. Only draped labels (up to about 256 px past
   * their tile) and custom layers with reach are drawn from them; less when overzoomed. Elevation tiles have a thin
   * ring, for the slopes at the edge.
   */
  protected ringReach(summary: MapStyleSummary | null, source: MapStyleSourceSummary, level: number, z: number): number {
    const type = source.type ?? 'vector'

    if (type === 'raster-dem') return ELEVATION_RING_REACH_TILES

    if (type !== 'vector') return -1

    const reachPixels = this.layerTypes.maximumReachPixelsAt(summary, level)

    // Shapes, circles included, come from the tile's own buffer
    if (reachPixels === 0 && !(summary?.drapedLabelSources ?? []).includes(source.id)) return -1

    return Math.max(0.5, reachPixels / TILE_SIZE_PIXELS) / 2 ** (level - z)
  }

  /** A raster source's bounds in normalised Web Mercator; null for the whole world. */
  protected getSourceRectangles(source: MapStyleSourceSummary): MercatorRectangle[] | null {
    if (source.bounds == null) return null

    let rectangles = this.sourceRectangles.get(source)

    if (rectangles === undefined) {
      const [westDegrees, southDegrees, eastDegrees, northDegrees] = source.bounds

      rectangles = boundsToMercatorRectangles({ westDegrees, southDegrees, eastDegrees, northDegrees })
      this.sourceRectangles.set(source, rectangles)
    }

    return rectangles
  }
}
