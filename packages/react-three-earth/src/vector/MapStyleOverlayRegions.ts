import type { RenderTarget } from 'three'

import type { ImageryCompositor } from '../tiles/imagery/ImageryCompositor.js'
import type { Lease } from './RefCountedCache.js'
import type { Box } from './worker/labels.js'
import {
  TILE_SIZE_PIXELS,
  type BackgroundPattern,
  type ImageChange,
  type MapStyleSourceSummary,
  type MercatorPoint,
  type QueryTile,
  type StyleImage,
} from './worker/types.js'
import { MapStyleOverlayStyle } from './MapStyleOverlayStyle.js'
import {
  type RegionTile,
  type LoadedBucket,
  ELEVATION_RING_REACH_TILES,
  type SourceTileWindow,
  addWindowTiles,
  geometryBounds,
  regionKey,
  parseRegionKey,
  bucketKey,
} from './mapStyleOverlaySupport.js'

/** Regions of a `MapStyleOverlay`: the tiles under each, loading and redrawing them, and runtime images. */
export abstract class MapStyleOverlayRegions extends MapStyleOverlayStyle {
  abstract calculateLevel(range: number[]): number

  protected abstract recomposeRegion(key: string, target: RenderTarget, compositor: ImageryCompositor): Promise<void>

  /** Whether an image of this id exists: added at runtime, or in the style's sprites once loaded. */
  hasImage(id: string): boolean {
    return this.images.has(id) || (this.summary?.spriteImageIds.includes(id) ?? false)
  }

  /**
   * Adds, replaces (`image`) or removes (`null`) a runtime image, and redraws what uses it: regions whose tiles
   * use it (rebuilt when it appeared, disappeared or changed size, only redrawn otherwise), or every region when
   * the background pattern does. Resolves once the change is applied in the worker.
   */
  setImage(id: string, image: StyleImage | null): Promise<void> {
    if (this.disposed) return Promise.resolve()

    if (image === null) this.images.delete(id)
    else this.images.set(id, image)

    this.reportedMissingImages.delete(id)
    if (!this.imagesSent) return Promise.resolve() // the first snapshot sends the current images

    const run = this.imageQueue.then(async () => {
      const backend = this.backend

      if (backend === null || this.disposed || this.summary === null) return

      const backgroundBefore = this.summary.backgroundPatternByZoom
      const change = await backend.setImage(id, image)

      if (this.disposed) return

      this.applyImageChange(id, change, backgroundBefore)
    })

    this.imageQueue = run.catch(() => {})

    return run
  }

  protected applyImageChange(id: string, change: ImageChange, backgroundBefore: ReadonlyArray<BackgroundPattern | null>): void {
    if (this.summary !== null) {
      this.summary.backgroundPatternByZoom = change.backgroundPatternByZoom
      this.summary.missingBackgroundImages = change.missingBackgroundImages
    }

    this.reportMissingImages(change.missingBackgroundImages)
    const usesId = (patterns: ReadonlyArray<BackgroundPattern | null>) => patterns.some(pattern => pattern?.imageId === id)

    if (usesId(backgroundBefore) || usesId(change.backgroundPatternByZoom)) {
      this.markRegionsStale(() => true)
      if (!change.rebuild) return
    }

    this.pruneImageUsers()
    // Every bucket that used the image, cached or evicted, and buckets still processing: they may have read
    // the image before the change.
    const affected = new Set(this.imageUsers.get(id))

    for (const key of this.buckets.keys()) if (this.buckets.isPending(key)) affected.add(key)

    if (change.rebuild) {
      for (const key of affected) this.buckets.discard(key)

      // Labels facing the viewer hold their tiles' meshes: process them again for the icon's new place.
      this.screenSymbols?.refresh(request => affected.has(bucketKey({ ...request, symbols: true })))
    }

    // Patterns are shapes: regions that draw these tiles for their labels only are unaffected.
    this.redrawRegions(affected, true)
  }

  protected recordImageUsers(bucketKey: string, images: readonly string[]): void {
    for (const users of this.imageUsers.values()) users.delete(bucketKey)

    for (const id of images) {
      let users = this.imageUsers.get(id)

      if (users === undefined) this.imageUsers.set(id, (users = new Set()))

      users.add(bucketKey)
    }
  }

  /**
   * Forgets users that no held region draws and the bucket cache no longer holds, so the record stays the size
   * of the view. Cached buckets stay: a region can take one back without loading it (and recording it) again.
   */
  protected pruneImageUsers(): void {
    const drawn = new Set<string>(this.buckets.keys())

    for (const key of this.regions.keys()) {
      const { range, level } = parseRegionKey(key)

      for (const tile of this.getRegionTiles(range, level)) drawn.add(tile.key)
    }

    for (const [id, users] of this.imageUsers) {
      for (const key of users) if (!drawn.has(key)) users.delete(key)

      if (users.size === 0) this.imageUsers.delete(id)
    }
  }

  /** Reports image ids not reported since they were last added. */
  protected reportMissingImages(ids: readonly string[]): void {
    for (const id of ids) {
      if (this.reportedMissingImages.has(id) || this.images.has(id)) continue

      this.reportedMissingImages.add(id)
      try {
        this.onStyleImageMissing?.(id)
      } catch (error) {
        console.error(error)
      }
    }
  }

  /**
   * Loaded region textures on visible terrain tiles, with their keys. Without visibility reports (an overlay not
   * driven by `ImageOverlayPlugin`, as in tests), every loaded region.
   */
  protected getDrawnRegions(): Array<{ key: string; range: number[]; level: number }> {
    const drawn: Array<{ key: string; range: number[]; level: number }> = []

    if (this.visibleRegions.size === 0) {
      for (const key of this.regions.keys()) if (this.regions.get(key) !== null) drawn.push({ key, ...parseRegionKey(key) })

      return drawn
    }

    for (const { range } of this.visibleRegions.values()) {
      const level = this.calculateLevel(range)
      const key = regionKey(range, level)

      if (this.regions.get(key) !== null) drawn.push({ key, range, level })
    }

    return drawn
  }

  /** The drawn regions over bounds; regions lie within 0 to 1, so they are also tried one world east and west (`shift`). */
  protected matchDrawnRegions(bounds: Box): Array<{ range: number[]; level: number; shift: number }> {
    const matches: Array<{ range: number[]; level: number; shift: number }> = []

    for (const region of this.getDrawnRegions()) {
      const [regionMinimumX = 0, regionMinimumY = 0, regionMaximumX = 0, regionMaximumY = 0] = region.range

      if (regionMaximumY < bounds.minimumY || regionMinimumY > bounds.maximumY) continue

      for (const shift of [0, 1, -1]) {
        if (regionMaximumX + shift < bounds.minimumX || regionMinimumX + shift > bounds.maximumX) continue

        matches.push({ range: region.range, level: region.level, shift })
      }
    }

    return matches
  }

  /** Vector tiles under a region at its zoom, plus a ring of neighbours for labels crossing its edges. */
  protected getRegionTiles(range: readonly number[], level: number): RegionTile[] {
    const tiles: RegionTile[] = []

    for (const source of this.summary?.sources ?? []) {
      if (!this.sourceDrawnAt(source, level)) continue

      const tileWindow = this.sourceTileWindow(source, range, level)

      if (tileWindow === null) continue

      addWindowTiles(tiles, tileWindow, false)
      if (tileWindow.reach >= 0) addWindowTiles(tiles, tileWindow, true)
    }

    return tiles
  }

  /** The tiles of a source a region covers, and how far around it ring tiles are read; null when it covers none. */
  protected sourceTileWindow(source: MapStyleSourceSummary, range: readonly number[], level: number): SourceTileWindow | null {
    const [minimumX = 0, minimumY = 0, maximumX = 0, maximumY = 0] = range
    const type = source.type ?? 'vector'
    const tileZoom = this.sourceTileZoom(source, level)
    const z = Math.max(0, Math.min(tileZoom, source.maximumZoom))
    const bounds = this.getSourceRectangles(source)
    const count = 2 ** z
    const epsilon = 1e-9
    const fromColumn = Math.floor(minimumX * count + epsilon)
    const toColumn = Math.floor(maximumX * count - epsilon)
    // Rows count from the north; normalised y grows to the north.
    const fromRow = Math.max(0, Math.floor((1 - maximumY) * count + epsilon))
    const toRow = Math.min(count - 1, Math.floor((1 - minimumY) * count - epsilon))

    if (fromRow > toRow) return null

    // Labels reach up to about 256 px beyond their tile, half a tile, and custom layers up to their reach (at most a
    // tile); less when overzoomed. Raster tiles have no ring; elevation tiles a thin one, for the slopes at the edge.
    const reach =
      type === 'vector'
        ? Math.max(0.5, this.maximumReachPixelsAt(level) / TILE_SIZE_PIXELS) / 2 ** (level - z)
        : type === 'raster-dem'
          ? ELEVATION_RING_REACH_TILES
          : -1

    return {
      source,
      level,
      z,
      count,
      fromColumn,
      toColumn,
      fromRow,
      toRow,
      regionLeft: minimumX * count,
      regionRight: maximumX * count,
      regionTop: (1 - maximumY) * count,
      regionBottom: (1 - minimumY) * count,
      reach,
      bounds,
    }
  }

  /**
   * Locks the region's buckets, one lease per distinct tile. A missing tile (404) is an empty bucket. Any
   * other failure fails the region, so 3DTilesRenderer reports a load error and retries it, rather than
   * caching a hole. Leases, not keys, so an `invalidate` meanwhile cannot make a release hit the new entry.
   */
  protected acquireBuckets(tiles: readonly RegionTile[]): Map<string, Lease<LoadedBucket>> {
    const leases = new Map<string, Lease<LoadedBucket>>()

    for (const tile of tiles) if (!leases.has(tile.key)) leases.set(tile.key, this.buckets.acquire(tile.key))

    return leases
  }

  protected recomposeStaleRegions(): void {
    const compositor = this.compositor
    const keys = [...this.staleRegions]

    this.staleRegions.clear()
    if (compositor === null || this.disposed) return

    for (const key of keys) {
      const target = this.regions.get(key)

      if (target === null) {
        // Its load just ended and the cache marks it loaded within microtasks: try again next frame.
        if (this.regions.isLoading(key) && !this.loadingRegions.has(key)) {
          this.staleRegions.add(key)
          compositor.runBeforeNextRender(this.startRecompositions)
        }

        continue // otherwise released meanwhile
      }

      void this.recomposeRegion(key, target, compositor)
    }
  }

  /**
   * The tiles a query reads: those the drawn regions under it draw, with the label ring each region reads, at the
   * zoom each region was drawn at. A point reads only the finest region under it (a parent still fading out does
   * not answer). Columns are unwrapped to sit next to the geometry across the antimeridian.
   */
  protected getQueryTiles(geometry: readonly MercatorPoint[]): QueryTile[] {
    let matches = this.matchDrawnRegions(geometryBounds(geometry))

    if (geometry.length === 1 && matches.length > 0) {
      const finest = Math.max(...matches.map(match => match.level))

      matches = matches.filter(match => match.level === finest)
    }

    const tiles = new Map<string, QueryTile>()

    for (const { range, level, shift } of matches) {
      for (const tile of this.getRegionTiles(range, level)) {
        const column = tile.column + shift * 2 ** tile.request.z
        const key = `${tile.key}/${column}`
        const known = tiles.get(key)

        if (known === undefined) tiles.set(key, { ...tile.request, column, labelsOnly: tile.textOnly })
        else if (!tile.textOnly) known.labelsOnly = false // covered by one region, in another's ring
      }
    }

    return [...tiles.values()]
  }
}
