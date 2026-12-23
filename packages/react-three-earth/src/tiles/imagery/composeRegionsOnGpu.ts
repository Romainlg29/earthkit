// Adapted from 3DTilesRendererJS v0.5.4 (Apache-2.0, (c) NASA-AMMOS and contributors, https://github.com/NASA-AMMOS/3DTilesRendererJS):
// RegionImageSource.js and overlays/utils.js (forEachTileInBounds), https://www.apache.org/licenses/LICENSE-2.0.
// Changed: tiles are composed on the GPU by an `ImageryCompositor` instead of a main-thread 2D canvas.

import type { RenderTarget, Texture } from 'three'

import type { CompositeDraw, ImageryCompositor } from './ImageryCompositor.js'

/** Range in the overlay's normalised projected space: [minimum x, minimum y, maximum x, maximum y]. */
export type NormalizedRange = [number, number, number, number]

/** The parts of 3DTilesRenderer's `TilingScheme` used here. */
export interface TilingSchemeLike {
  minLevel: number
  maxLevel: number
  getTilesInRange(minX: number, minY: number, maxX: number, maxY: number, level: number, normalized: boolean): NormalizedRange
  getTileBounds(x: number, y: number, level: number, normalized: boolean, clamp: boolean): NormalizedRange
}

/** The parts of 3DTilesRenderer's `TiledImageSource` (a ref-counted tile cache) used here. */
export interface TiledImageSourceLike {
  tiling: TilingSchemeLike
  get(x: number, y: number, level: number): Texture | null
}

/**
 * The parts of 3DTilesRenderer's private `TiledRegionImageSource` used here. It is a ref-counted cache
 * (`DataCache`) of one texture per terrain-tile range, built by `fetchItem` and freed by `disposeItem`.
 */
export interface TiledRegionImageSourceLike {
  tiledImageSource: TiledImageSourceLike
  resolution: number
  fetchItem(tokens: number[], signal?: AbortSignal): Promise<Texture | null> | Texture | null
  disposeItem(item: Texture | null, tokens: number[]): void
  _markImages(range: NormalizedRange, level: number, release: boolean): Promise<unknown> | null
}

// Normalised bounds closer than this are the same tile (upstream's BOUNDS_EPSILON).
const BOUNDS_EPSILON = 1e-10

/** Calls back with every source tile covering the range at the level (clamped to the tiling's levels). */
export const forEachTileInBounds = (
  range: NormalizedRange,
  level: number,
  tiling: TilingSchemeLike,
  callback: (x: number, y: number, level: number) => void,
): void => {
  // Pull the bounds in a little so a range that matches a tile exactly does not touch its neighbours.
  const [minimumX, minimumY, maximumX, maximumY] = range
  const epsilonX = (maximumX - minimumX) * 1e-4
  const epsilonY = (maximumY - minimumY) * 1e-4
  const clampedLevel = Math.max(Math.min(level, tiling.maxLevel), tiling.minLevel)
  const [fromX, fromY, toX, toY] = tiling.getTilesInRange(
    minimumX + epsilonX,
    minimumY + epsilonY,
    maximumX - epsilonX,
    maximumY - epsilonY,
    clampedLevel,
    true,
  )

  for (let x = fromX; x <= toX; x++) {
    for (let y = fromY; y <= toY; y++) callback(x, y, clampedLevel)
  }
}

/** Maps each covering tile's bounds into the range's own 0 to 1 space, in 64-bit on the CPU. */
export const getCompositeDraws = (range: NormalizedRange, level: number, source: TiledImageSourceLike): CompositeDraw[] => {
  const [minimumX, minimumY, maximumX, maximumY] = range
  const width = maximumX - minimumX
  const height = maximumY - minimumY
  const draws: CompositeDraw[] = []

  forEachTileInBounds(range, level, source.tiling, (x, y, tileLevel) => {
    const texture = source.get(x, y, tileLevel)

    if (texture === null) return

    const bounds = source.tiling.getTileBounds(x, y, tileLevel, true, false)

    draws.push({
      texture,
      minimumX: (bounds[0] - minimumX) / width,
      minimumY: (bounds[1] - minimumY) / height,
      maximumX: (bounds[2] - minimumX) / width,
      maximumY: (bounds[3] - minimumY) / height,
    })
  })

  return draws
}

/** The single tile whose bounds are exactly the range, if there is one. */
const findExactTile = (range: NormalizedRange, level: number, tiling: TilingSchemeLike): [number, number, number] | null => {
  let exact: [number, number, number] | null = null

  forEachTileInBounds(range, level, tiling, (x, y, tileLevel) => {
    const bounds = tiling.getTileBounds(x, y, tileLevel, true, false)

    if (bounds.every((value, index) => Math.abs(value - range[index]!) <= BOUNDS_EPSILON)) exact = [x, y, tileLevel]
  })

  return exact
}

/** Lets the overlay mark a region as waited for, so its composition jumps ahead of preloads. */
export interface GpuRegionComposition {
  /** Call when 3DTilesRenderer starts waiting for the region (`getTexture`), with the cache tokens. */
  prioritize(tokens: readonly number[]): void
}

/** What one patched region source keeps between its fetches. */
interface RegionCompositionState {
  regionSource: TiledRegionImageSourceLike
  // Items this patch produced: the cache must not dispose them (targets are freed on abort, source tiles
  // belong to the tiled image source).
  ownItems: WeakSet<Texture>
  // By cache key: regions being fetched, those of them waited for, and their queued compositions' targets.
  // Counts, not a set: a dropped entry's fetch can still be settling when the key is fetched again.
  fetchingKeys: Map<string, number>
  waitedKeys: Set<string>
  queuedTargets: Map<string, RenderTarget>
}

/** Hands out the one source tile that covers the range exactly, so the terrain shows the tile itself. */
const shareExactTile = (
  state: RegionCompositionState,
  compositor: ImageryCompositor,
  exact: [number, number, number],
  signal?: AbortSignal,
): Texture | null => {
  // Not a clone: on WebGPU three keys GPU textures by Texture object, so a clone would upload a second copy.
  const texture = state.regionSource.tiledImageSource.get(...exact)

  if (texture === null) return null

  compositor.configureSampling(texture)
  state.ownItems.add(texture)
  compositor.retainTexture(texture)
  signal?.addEventListener('abort', () => compositor.releaseTexture(texture), { once: true })

  return texture
}

/** Composes the region the cache tokens name into a render target, or hands out the exact source tile. */
const composeRegion = async (state: RegionCompositionState, compositor: ImageryCompositor, tokens: number[], signal?: AbortSignal): Promise<Texture | null> => {
  const [minimumX = 0, minimumY = 0, maximumX = 0, maximumY = 0, level = 0] = tokens
  const range: NormalizedRange = [minimumX, minimumY, maximumX, maximumY]
  const { regionSource, ownItems, waitedKeys, queuedTargets } = state
  const { tiledImageSource } = regionSource
  const key = tokens.join('_')

  await regionSource._markImages(range, level, false)
  signal?.throwIfAborted()

  const exact = findExactTile(range, level, tiledImageSource.tiling)

  if (exact !== null) return shareExactTile(state, compositor, exact, signal)

  const target = compositor.createTarget(regionSource.resolution)

  ownItems.add(target.texture)
  signal?.addEventListener('abort', () => target.dispose(), { once: true })
  queuedTargets.set(key, target)
  try {
    return await compositor.enqueue(target, getCompositeDraws(range, level, tiledImageSource), signal, waitedKeys.has(key) ? 'waited' : 'preload')
  } catch (error) {
    target.dispose() // the cache gets no item; safe to call twice

    throw error
  } finally {
    if (queuedTargets.get(key) === target) queuedTargets.delete(key)
  }
}

/** Counts a fetch of the key in, runs it, and counts it out (forgetting the wait with the last one). */
const trackFetch = async (state: RegionCompositionState, key: string, fetch: () => Promise<Texture | null>): Promise<Texture | null> => {
  const { fetchingKeys, waitedKeys } = state

  fetchingKeys.set(key, (fetchingKeys.get(key) ?? 0) + 1)
  try {
    return await fetch()
  } finally {
    const count = (fetchingKeys.get(key) ?? 1) - 1

    if (count > 0) fetchingKeys.set(key, count)
    else {
      fetchingKeys.delete(key)
      waitedKeys.delete(key)
    }
  }
}

/**
 * Makes a `TiledRegionImageSource` compose on the GPU, replacing its `fetchItem` and `disposeItem` on the
 * instance (the class is private to 3DTilesRenderer). Ref counting, source-tile locking and `hasContent` stay
 * upstream. When `getCompositor` returns null it falls back to the upstream canvas composition. Why the abort
 * listener frees each entry: docs/spike/SPIKE.md, "Imagery".
 */
export const composeRegionsOnGpu = (regionSource: TiledRegionImageSourceLike, getCompositor: () => ImageryCompositor | null): GpuRegionComposition => {
  const upstreamFetchItem = regionSource.fetchItem.bind(regionSource)
  const upstreamDisposeItem = regionSource.disposeItem.bind(regionSource)
  const state: RegionCompositionState = {
    regionSource,
    ownItems: new WeakSet<Texture>(),
    fetchingKeys: new Map<string, number>(),
    waitedKeys: new Set<string>(),
    queuedTargets: new Map<string, RenderTarget>(),
  }

  regionSource.fetchItem = (tokens: number[], signal?: AbortSignal): Promise<Texture | null> => {
    const compositor = getCompositor()

    if (compositor === null) return Promise.resolve(upstreamFetchItem(tokens, signal))

    return trackFetch(state, tokens.join('_'), () => composeRegion(state, compositor, tokens, signal))
  }
  regionSource.disposeItem = (item, tokens) => {
    upstreamDisposeItem(item !== null && state.ownItems.has(item) ? null : item, tokens)
  }

  return {
    prioritize(tokens) {
      const key = tokens.join('_')
      const target = state.queuedTargets.get(key)
      const compositor = getCompositor()

      if (target !== undefined && compositor !== null) compositor.prioritize(target)
      // Still downloading its source tiles: queue it as waited for when it gets there.
      else if (state.fetchingKeys.has(key)) state.waitedKeys.add(key)
    },
  }
}
