import type { RenderTarget, Texture } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

import type { COMPOSITION_DEFERRED, ImageryCompositor } from '../../tiles/imagery/ImageryCompositor.js'
import { asError } from '../errors.js'
import { RefCountedCache, type Lease } from '../RefCountedCache.js'
import { drawnTileKeys, looksTheSame, mergeStaleness, type Staleness } from './regionStaleness.js'
import type { Box } from '../worker/labels.js'
import type { MercatorPoint, QueryTile } from '../worker/types.js'
import {
  abortable,
  geometryBounds,
  parseRegionKey,
  regionKey,
  type LoadedBucket,
  type Recomposition,
  type RegionContents,
  type RegionTile,
  type RegionWork,
} from '../mapStyleOverlaySupport.js'

/** How long the tiles of a region that failed are kept: the longest wait of `FailedTextureRetry`, and a slow batch before it. */
const KEPT_BUCKETS_MILLISECONDS = 120_000

/** A region texture drawn now, with its key. */
interface DrawnRegion {
  key: string
  range: number[]
  level: number
}

/** What `RegionTextures` reads from its overlay. */
export interface RegionTexturesOptions {
  /** The overlay: the compositor regions draw through, whether it was disposed, and the zoom of a range. */
  overlay: { readonly compositor: ImageryCompositor | null; readonly isDisposed: boolean; calculateLevel(range: number[]): number }
  /** Pixels across a new region texture. */
  resolution: () => number
  /** The tiles a region draws. */
  tilesOf: (range: readonly number[], level: number) => RegionTile[]
  /** The processed tiles regions lock while they draw. */
  buckets: RefCountedCache<LoadedBucket>
  /** Draws a region into its texture (`MapStyleOverlay.drawRegion`). */
  draw: (renderer: WebGPURenderer, compositor: ImageryCompositor, output: RenderTarget, region: RegionContents) => void | typeof COMPOSITION_DEFERRED
}

/**
 * The region textures of a `MapStyleOverlay`: their first loads, their redraws in place after a change, and which of
 * them visible terrain tiles show.
 *
 * @internal
 */
export class RegionTextures {
  readonly regions: RefCountedCache<RenderTarget>

  /** Targets of first loads waiting in the compositor's queue, by region key. */
  protected readonly queuedTargets = new Map<string, RenderTarget>()

  /** Regions 3DTilesRenderer waits for: drawn before preloads. */
  protected readonly waitedRegions = new Set<string>()

  /** First loads in flight, by region key. */
  protected readonly loadingRegions = new Map<string, RegionWork>()

  /** Lets go of the tiles kept for regions that failed, by region key. */
  protected readonly releaseKept = new Map<string, () => void>()
  /** Redraws in flight, by region key. */
  protected readonly recompositions = new Map<string, Recomposition>()

  /** Loaded regions to redraw at the start of the next compositor frame, with what changed under them. */
  protected readonly staleRegions = new Map<string, Staleness>()

  /** The tiles that put something in each texture when it was last drawn; none for one whose last redraw failed. */
  protected readonly drawnTiles = new WeakMap<RenderTarget, ReadonlySet<string>>()

  protected readonly startRecompositions = (): void => this.recomposeStaleRegions()

  /** Ranges of regions on visible terrain tiles, with how many visible tiles show each (`setVisible`). */
  protected readonly visibleRegions = new Map<string, { range: number[]; count: number }>()

  constructor(protected readonly options: RegionTexturesOptions) {
    this.regions = new RefCountedCache<RenderTarget>({
      load: (key, signal) => this.loadRegion(key, signal),
      dispose: (target, key) => {
        this.disposeRegion(target, key)
      },
    })
  }

  /** Locks a region's texture until `release`. */
  lock(key: string): Promise<Texture> {
    return this.regions.lock(key).then(target => target.texture)
  }

  /** A locked region's texture, drawn before preloads from now on; null when it is not locked. */
  getTexture(key: string): Promise<Texture | null> {
    const target = this.queuedTargets.get(key)
    const region = this.regions.peek(key)

    if (target !== undefined) this.options.overlay.compositor?.prioritize(target)
    else if (region !== null && this.regions.get(key) === null) this.waitedRegions.add(key) // still loading its tiles

    return region === null ? Promise.resolve(null) : region.then(result => result.texture)
  }

  release(key: string): void {
    this.regions.release(key)
    if (this.regions.peek(key) === null) this.waitedRegions.delete(key)
  }

  /** Counts a visible terrain tile showing a region, or one fewer. */
  setVisible(range: number[], visible: boolean): void {
    const key = range.join('_')
    const entry = this.visibleRegions.get(key)
    const count = (entry?.count ?? 0) + (visible ? 1 : -1)

    if (count <= 0) this.visibleRegions.delete(key)
    else if (entry === undefined) this.visibleRegions.set(key, { range: [...range], count })
    else entry.count = count
  }

  /** Regions waiting to be redrawn, or being redrawn. */
  get pending(): number {
    let staleLoads = 0

    for (const work of this.loadingRegions.values()) if (work.stale !== null) staleLoads++

    return this.staleRegions.size + this.recompositions.size + staleLoads
  }

  /** A region's texture leaves the cache: its redraw in flight stops. */
  protected disposeRegion(target: RenderTarget, key: string): void {
    const recomposition = this.recompositions.get(key)

    if (recomposition?.target === target) {
      recomposition.controller.abort(new DOMException('MapStyleSource: region released', 'AbortError'))
      this.recompositions.delete(key)
    }

    this.staleRegions.delete(key)
    target.dispose()
  }

  /** Marks regions for a redraw in place next frame; loads and redraws in flight redraw once more when they end. */
  markStale(selects: (regionKey: string) => boolean): void {
    this.markStaleBy(key => (selects(key) ? 'everything' : null))
  }

  /** Marks the regions drawing a tile that `selects`, whose contents changed, for a redraw: skipped where it shows nothing, before and after. */
  markStaleWhereTiles(selects: (tile: RegionTile) => boolean): void {
    this.markStaleBy(key => {
      const { range, level } = parseRegionKey(key)
      const changed = this.options.tilesOf(range, level).filter(tile => selects(tile))

      return changed.length === 0 ? null : new Set(changed.map(tile => tile.key))
    })
  }

  protected markStaleBy(stalenessOf: (regionKey: string) => Staleness | null): void {
    for (const key of this.regions.keys()) {
      const staleness = stalenessOf(key)

      if (staleness === null) continue

      const work = this.loadingRegions.get(key) ?? this.recompositions.get(key)

      if (work !== undefined) work.stale = mergeStaleness(work.stale, staleness)
      // Loaded, or between the end of its load and the cache marking it loaded: redraw next frame.
      else if (this.regions.get(key) !== null || this.regions.isLoading(key)) this.markRegionStale(key, staleness)
    }

    if (this.staleRegions.size > 0) this.options.overlay.compositor?.runBeforeNextRender(this.startRecompositions)
  }

  protected markRegionStale(key: string, staleness: Staleness): void {
    this.staleRegions.set(key, mergeStaleness(this.staleRegions.get(key), staleness))
  }

  /** The keys of the tiles held regions draw. */
  collectDrawnTileKeys(keys: Set<string>): void {
    for (const key of this.regions.keys()) {
      const { range, level } = parseRegionKey(key)

      for (const tile of this.options.tilesOf(range, level)) keys.add(tile.key)
    }
  }

  /** The tiles of a source the loaded regions draw (ring tiles not included). */
  loadedSourceTiles(sourceId: string): Array<{ x: number; y: number; z: number }> {
    const tiles = new Map<string, { x: number; y: number; z: number }>()

    for (const key of this.regions.keys()) {
      if (this.regions.get(key) === null) continue

      const { range, level } = parseRegionKey(key)

      for (const tile of this.options.tilesOf(range, level)) {
        if (tile.textOnly || tile.request.sourceId !== sourceId) continue

        const { x, y, z } = tile.request

        tiles.set(`${z}/${x}/${y}`, { x, y, z })
      }
    }

    return [...tiles.values()]
  }

  /**
   * Locks the region's buckets, one lease per distinct tile. A missing tile (404) is an empty bucket. Any other failure
   * fails the region, so `ImageOverlayPlugin` asks for it again (`FailedTextureRetry`), rather than caching a hole. Leases, not
   * keys, so an `invalidate` meanwhile cannot make a release hit the new entry.
   */
  protected acquireBuckets(tiles: readonly RegionTile[]): Map<string, Lease<LoadedBucket>> {
    const leases = new Map<string, Lease<LoadedBucket>>()

    for (const tile of tiles) if (!leases.has(tile.key)) leases.set(tile.key, this.options.buckets.acquire(tile.key))

    return leases
  }

  protected async loadRegion(key: string, signal: AbortSignal): Promise<RenderTarget> {
    const { range, level } = parseRegionKey(key)
    const tiles = this.options.tilesOf(range, level)
    const work: RegionWork = { stale: null }

    this.loadingRegions.set(key, work)
    const leases = this.acquireBuckets(tiles)
    let failed = false

    // This try holds them now.
    this.releaseKept.get(key)?.()

    try {
      const buckets = await abortable(Promise.all(tiles.map(tile => leases.get(tile.key)!.promise)), signal)
      const compositor = this.options.overlay.compositor

      if (compositor === null) throw new Error('MapStyleSource: needs the GPU compositor of ImageOverlayPlugin (add it through Terrain).')

      const target = await this.drawFirst(key, compositor, { range, level, tiles, buckets }, signal)

      // Invalidated while loading: show what was drawn now, and redraw it next frame.
      if (work.stale !== null) {
        this.markRegionStale(key, work.stale)
        compositor.runBeforeNextRender(this.startRecompositions)
      }

      return target
    } catch (error) {
      failed = !signal.aborted

      throw error
    } finally {
      if (this.loadingRegions.get(key) === work) this.loadingRegions.delete(key)

      this.waitedRegions.delete(key)
      if (failed) this.keepBuckets(key, leases, signal)
      else for (const lease of leases.values()) lease.release()
    }
  }

  /**
   * Keeps the tiles of a region that failed, but for those that failed themselves, until it is asked for again: a region
   * draws dozens, and with a few in ten failing would never have them all at once.
   */
  protected keepBuckets(key: string, leases: ReadonlyMap<string, Lease<LoadedBucket>>, signal: AbortSignal): void {
    // A new try lets go of the region first, and asks for it again in the same turn of the event loop.
    const onAbort = (): void => void setTimeout(release)
    const release = (): void => {
      clearTimeout(timer)
      // It would keep the tiles in memory as long as the region is locked.
      signal.removeEventListener('abort', onAbort)
      for (const lease of leases.values()) lease.release()

      if (this.releaseKept.get(key) === release) this.releaseKept.delete(key)
    }
    const timer = setTimeout(release, KEPT_BUCKETS_MILLISECONDS)

    for (const lease of leases.values()) lease.promise.catch(() => lease.release())

    signal.addEventListener('abort', onAbort, { once: true })
    this.releaseKept.set(key, release)
  }

  /** Draws a region's first texture through the compositor's queue. */
  protected async drawFirst(key: string, compositor: ImageryCompositor, region: RegionContents, signal: AbortSignal): Promise<RenderTarget> {
    const target = compositor.createTarget(this.options.resolution())

    target.texture.name = 'MapStyleComposite'
    this.queuedTargets.set(key, target)
    try {
      await compositor.enqueueRender(
        target,
        (renderer, output) => this.options.draw(renderer, compositor, output, region),
        signal,
        this.waitedRegions.has(key) ? 'waited' : 'preload',
      )
    } catch (error) {
      target.dispose()

      throw error
    } finally {
      this.queuedTargets.delete(key)
    }

    this.drawnTiles.set(target, drawnTileKeys(region))

    return target
  }

  protected recomposeStaleRegions(): void {
    const compositor = this.options.overlay.compositor
    const stale = new Map(this.staleRegions)

    this.staleRegions.clear()
    if (compositor === null || this.options.overlay.isDisposed) return

    // Those on screen ask for their tiles first, so the worker builds what shows before the rest
    for (const { range } of this.visibleRegions.values()) {
      const key = regionKey(range, this.options.overlay.calculateLevel(range))

      const staleness = stale.get(key)

      if (staleness === undefined) continue

      stale.delete(key)
      this.recomposeStaleRegion(key, staleness, compositor)
    }

    for (const [key, staleness] of stale) this.recomposeStaleRegion(key, staleness, compositor)
  }

  protected recomposeStaleRegion(key: string, staleness: Staleness, compositor: ImageryCompositor): void {
    const target = this.regions.get(key)

    if (target !== null) {
      void this.recomposeRegion(key, target, staleness, compositor)
    } else if (this.regions.isLoading(key) && !this.loadingRegions.has(key)) {
      // Its load just ended and the cache marks it loaded within microtasks: try again next frame (otherwise released meanwhile).
      this.markRegionStale(key, staleness)
      compositor.runBeforeNextRender(this.startRecompositions)
    }
  }

  /** Redraws a loaded region into its own target, in place, with freshly processed tiles. */
  protected async recomposeRegion(key: string, target: RenderTarget, staleness: Staleness, compositor: ImageryCompositor): Promise<void> {
    const work: Recomposition = { stale: null, target, controller: new AbortController() }

    this.recompositions.set(key, work)
    const { signal } = work.controller
    const { range, level } = parseRegionKey(key)
    const tiles = this.options.tilesOf(range, level)
    const leases = this.acquireBuckets(tiles)

    try {
      const buckets = await abortable(Promise.all(tiles.map(tile => leases.get(tile.key)!.promise)), signal)
      const region: RegionContents = { range, level, tiles, buckets }
      const drawn = drawnTileKeys(region)

      if (looksTheSame(staleness, this.drawnTiles.get(target), drawn)) return

      await compositor.enqueueRender(target, (renderer, output) => this.options.draw(renderer, compositor, output, region), signal, 'recomposition')
      this.drawnTiles.set(target, drawn)
    } catch (error) {
      // What failed to show is not kept: the next change, whatever it is, draws the region
      this.drawnTiles.delete(target)
      if (!signal.aborted) {
        console.warn(
          `MapStyleSource: a region could not be redrawn after invalidate() and keeps its previous content; call invalidate() again to retry. ${asError(error).message}`,
        )
      }
    } finally {
      for (const lease of leases.values()) lease.release()

      this.endRecomposition(key, work, compositor)
    }
  }

  /** A redraw ended: redraw again next frame when it went stale meanwhile, else ask for a last frame when none is left. */
  protected endRecomposition(key: string, work: Recomposition, compositor: ImageryCompositor): void {
    if (this.recompositions.get(key) === work) this.recompositions.delete(key)

    if (work.stale !== null && !work.controller.signal.aborted && !this.options.overlay.isDisposed) {
      this.markRegionStale(key, work.stale)
      compositor.runBeforeNextRender(this.startRecompositions)
    } else if (this.pending === 0) {
      // The last redraw settled after its frame: ask for one more, so `loading` turns false (and `idle` fires) on demand-driven hosts.
      compositor.onQueued?.()
    }
  }

  /**
   * Loaded region textures on visible terrain tiles, with their keys. Without visibility reports (an overlay not
   * driven by `ImageOverlayPlugin`, as in tests), every loaded region.
   */
  protected getDrawnRegions(): DrawnRegion[] {
    const drawn: DrawnRegion[] = []

    if (this.visibleRegions.size === 0) {
      for (const key of this.regions.keys()) if (this.regions.get(key) !== null) drawn.push({ key, ...parseRegionKey(key) })

      return drawn
    }

    for (const { range } of this.visibleRegions.values()) {
      const level = this.options.overlay.calculateLevel(range)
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

  /**
   * The tiles a query reads: those the drawn regions under it draw, with the label ring each region reads, at the
   * zoom each region was drawn at. A point reads only the finest region under it (a parent still fading out does
   * not answer). Columns are unwrapped to sit next to the geometry across the antimeridian.
   */
  queryTiles(geometry: readonly MercatorPoint[]): QueryTile[] {
    let matches = this.matchDrawnRegions(geometryBounds(geometry))

    if (geometry.length === 1 && matches.length > 0) {
      const finest = Math.max(...matches.map(match => match.level))

      matches = matches.filter(match => match.level === finest)
    }

    const tiles = new Map<string, QueryTile>()

    for (const { range, level, shift } of matches) {
      for (const tile of this.options.tilesOf(range, level)) {
        const column = tile.column + shift * 2 ** tile.request.z
        const key = `${tile.key}/${column}`
        const known = tiles.get(key)

        if (known === undefined) tiles.set(key, { ...tile.request, column, labelsOnly: tile.textOnly })
        else if (!tile.textOnly) known.labelsOnly = false // covered by one region, in another's ring
      }
    }

    return [...tiles.values()]
  }

  dispose(): void {
    this.regions.dispose()
  }
}
