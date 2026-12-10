import type { Texture } from 'three'

import type { GeographicBounds } from '../core/camera.js'
import { setRegionVisibleBalanced } from '../tiles/regionVisibility.js'
import type { GpuComposedOverlay } from '../tiles/imagery/XYZImageryOverlay.js'
import type { ExtrusionsHost } from './extrusions/Extrusions.js'
import type { ScreenSymbolsHost } from './symbols/ScreenSymbols.js'
import { boundsToMercatorRectangles, tileOverlaps } from './worker/rectangles.js'
import { TILE_SIZE_PIXELS, type MercatorPoint, type RenderedSourceFeature, type SourceFeature } from './worker/types.js'
import { MapStyleOverlayDrawing } from './MapStyleOverlayDrawing.js'
import { type RenderedFeatureQueryOptions, type SourceFeatureQueryOptions, regionKey, parseRegionKey, sourceQueryTiles } from './mapStyleOverlaySupport.js'

export {
  bucketKey,
  MAXIMUM_SOURCE_QUERY_TILES,
  sourceQueryTiles,
  type MapStyleOverlayOptions,
  type RenderedFeatureQueryOptions,
  type SourceFeatureQueryOptions,
} from './mapStyleOverlaySupport.js'

/**
 * Renders a MapLibre style (vector tiles from XYZ, TileJSON or PMTiles) onto terrain tiles, on the GPU: tiles are
 * processed in a worker and drawn straight into each terrain region's texture at the region's own resolution, through
 * the shared `ImageryCompositor` under its per-frame budget. `invalidate` redraws changed regions in place, with no
 * flicker and no hole. It extends 3DTilesRenderer's `XYZTilesOverlay` only for its Web Mercator tiling.
 *
 * @example
 * ```ts
 * import { MapStyleOverlay } from '@earthkit/globe/vector'
 * import type { ImageOverlayPlugin } from '@earthkit/globe/tiles'
 *
 * declare const overlays: ImageOverlayPlugin
 *
 * // What <MapStyleSource> builds: the style's layers drawn onto the terrain, with labels and buildings.
 * const overlay = new MapStyleOverlay({
 *   style: 'https://example.com/style.json',
 *   symbols: 'screen',
 *   extrusions: '3d',
 *   onLoad: summary => console.info(summary),
 * })
 * overlays.addOverlay(overlay)
 * ```
 */
export class MapStyleOverlay extends MapStyleOverlayDrawing implements GpuComposedOverlay, ScreenSymbolsHost, ExtrusionsHost {
  /** Smallest zoom whose 512-pixel tiles have at least `resolution` pixels across the range. */
  calculateLevel(range: number[]): number {
    const [minimumX = 0, minimumY = 0, maximumX = 0, maximumY = 0] = range
    const size = Math.max(maximumX - minimumX, maximumY - minimumY)
    const level = Math.ceil(Math.log2(this.resolution / (TILE_SIZE_PIXELS * size)) - 1e-6)

    return Math.min(Math.max(level, 0), this.options.maximumZoom)
  }

  hasContent(range: number[]): boolean {
    const summary = this.summary

    if (summary === null) return false

    const level = this.calculateLevel(range)
    const zoom = Math.min(level, summary.backgroundByZoom.length - 1)

    return (
      (summary.backgroundByZoom[zoom] ?? null) !== null ||
      (summary.backgroundPatternByZoom[zoom] ?? null) !== null ||
      summary.sources.some(source => this.sourceDrawnAt(source, level))
    )
  }

  lockTexture(range: number[]): Promise<Texture> {
    return this.regions.lock(regionKey(range, this.calculateLevel(range))).then(target => target.texture)
  }

  // 3DTilesRenderer calls this when it starts waiting for the texture: draw it before preloads.
  getTexture(range: number[]): Promise<Texture | null> {
    const key = regionKey(range, this.calculateLevel(range))
    const target = this.queuedTargets.get(key)
    const region = this.regions.peek(key)

    if (target !== undefined) this.compositor?.prioritize(target)
    else if (region !== null && this.regions.get(key) === null) this.waitedRegions.add(key) // still loading its tiles

    return region === null ? Promise.resolve(null) : region.then(result => result.texture)
  }

  releaseTexture(range: number[]): void {
    const key = regionKey(range, this.calculateLevel(range))

    this.regions.release(key)
    if (this.regions.peek(key) === null) this.waitedRegions.delete(key)
  }

  shouldSplit(range: number[]): boolean {
    return this.calculateLevel(range) < this.options.maximumZoom
  }

  setResolution(resolution: number): void {
    this.resolution = resolution
  }

  /**
   * Redraws the regions whose content may have changed within `bounds` (no argument: everywhere), for tiles
   * whose data changed on the server, for example. Cached tiles there are fetched and processed again, and
   * regions whose labels reach into the bounds redraw too. Each region keeps its current texture until the
   * new one replaces it. Calls within a frame are coalesced; redraws share the compositor's per-frame budget,
   * after first textures of visible tiles.
   */
  invalidate(bounds?: GeographicBounds): void {
    if (this.disposed) return

    const rectangles = bounds === undefined ? null : boundsToMercatorRectangles(bounds)

    this.backend?.invalidate(rectangles)
    this.rebuildTiles(({ x, y, z }) => tileOverlaps(x, y, z, rectangles))
  }

  /**
   * The features drawn under a point or polygon (normalised Web Mercator), top-most first: labels, which draw above
   * every shape, then shapes from the top style layer down. Hits are tested against the tiles drawn there, at the
   * zoom the terrain is textured at, with line widths, circle radii and placed label boxes as drawn. Resolves to no
   * features before the style has loaded or where no texture is drawn yet. `screenBox` (CSS pixels: left, top,
   * right, bottom) is where the query lies on the screen, to hit the labels facing the viewer.
   */
  async queryRenderedFeatures(
    geometry: readonly MercatorPoint[],
    options: RenderedFeatureQueryOptions = {},
    screenBox?: readonly [number, number, number, number],
  ): Promise<RenderedSourceFeature[]> {
    const backend = this.backend

    if (this.disposed || backend === null || this.summary === null || geometry.length === 0) return []

    const tiles = this.getQueryTiles(geometry)
    const screenLabels =
      screenBox === undefined || this.screenSymbols === null || this.opacity <= 0
        ? []
        : this.screenSymbols.hitScreenLabels(screenBox, Math.max(0, options.tolerancePixels ?? 0))

    if (tiles.length === 0 && screenLabels.length === 0) return []

    const features = await backend.queryRenderedFeatures({
      screenLabels,
      geometry: geometry.map(({ x, y }) => ({ x, y })),
      tiles,
      layers: options.layers === undefined ? null : [...options.layers],
      filter: options.filter ?? null,
      tolerancePixels: Math.max(0, options.tolerancePixels ?? 0),
    })

    return features
  }

  /**
   * Every feature of a style source in the tiles drawn now (MapLibre's `querySourceFeatures`), drawn by a layer or
   * not. A feature crossing tiles is listed once per tile, its geometry clipped to each.
   */
  async querySourceFeatures(sourceId: string, options: SourceFeatureQueryOptions = {}): Promise<SourceFeature[]> {
    if (options.bounds !== undefined) return this.querySourceFeaturesInBounds(sourceId, options.bounds, options)

    const backend = this.backend

    if (this.disposed || backend === null || this.summary === null) return []

    this.assertSource(sourceId)

    const tiles = new Map<string, { x: number; y: number; z: number }>()

    for (const key of this.regions.keys()) {
      if (this.regions.get(key) === null) continue

      const { range, level } = parseRegionKey(key)

      for (const tile of this.getRegionTiles(range, level)) {
        if (tile.textOnly || tile.request.sourceId !== sourceId) continue

        const { x, y, z } = tile.request

        tiles.set(`${z}/${x}/${y}`, { x, y, z })
      }
    }

    if (tiles.size === 0) return []

    const features = await backend.querySourceFeatures({
      sourceId,
      sourceLayer: options.sourceLayer ?? null,
      filter: options.filter ?? null,
      tiles: [...tiles.values()],
    })

    return features
  }

  /** Settles once the style has loaded and the backend started (or failed to), or the overlay is disposed. */
  whenBackendReady(): Promise<void> {
    return this.backendReady
  }

  /** Whether the style has loaded and the backend started, or failed to (then `summary` stays null), or it is disposed. */
  get isBackendSettled(): boolean {
    return this.backendSettled
  }

  /** Throws, stating the fix, when the style has no source of this id. */
  protected assertSource(sourceId: string): void {
    if (this.mapStyle.getSource(sourceId) !== undefined) return

    throw new Error(
      `MapStyleSource.querySourceFeatures: the style has no source "${sourceId}"; pass one of ${JSON.stringify(Object.keys(this.mapStyle.getStyle()?.sources ?? {}))}.`,
    )
  }

  /** `querySourceFeatures` over bounds: the source's tiles there at one zoom, loaded or not. */
  protected async querySourceFeaturesInBounds(sourceId: string, bounds: GeographicBounds, options: SourceFeatureQueryOptions): Promise<SourceFeature[]> {
    const tilesAt = sourceQueryTiles(bounds, options.zoom)

    await this.backendReady
    const backend = this.backend

    if (this.disposed || backend === null || this.summary === null) return []

    this.assertSource(sourceId)

    const source = this.summary.sources.find(candidate => candidate.id === sourceId)
    const styleType = (this.mapStyle.getSource(sourceId) as { type?: string } | undefined)?.type

    if (source === undefined && (styleType === 'vector' || styleType === 'geojson')) {
      throw new Error(
        `MapStyleSource.querySourceFeatures: no style layer reads source "${sourceId}", so its tiles are not loaded; add a layer reading it (one with \`layout: { visibility: 'none' }\` is enough).`,
      )
    }

    if (source === undefined || (source.type ?? 'vector') !== 'vector') return [] // raster tiles hold no features

    const tiles = tilesAt(source.minimumZoom, source.maximumZoom)

    return tiles.length === 0 ? [] : backend.querySourceFeatures({ sourceId, sourceLayer: options.sourceLayer ?? null, filter: options.filter ?? null, tiles })
  }

  // 3DTilesRenderer tells which regions the visible terrain tiles show; a region stays locked (and loaded) while its
  // tile is only cached, so being loaded does not mean being drawn.
  setRegionVisible(range: number[] | null, visible: boolean): void {
    setRegionVisibleBalanced(this, range, visible)
    if (range === null) return

    const key = range.join('_')
    const entry = this.visibleRegions.get(key)
    const count = (entry?.count ?? 0) + (visible ? 1 : -1)

    if (count <= 0) this.visibleRegions.delete(key)
    else if (entry === undefined) this.visibleRegions.set(key, { range: [...range], count })
    else entry.count = count
  }

  /** Regions waiting to be redrawn after `invalidate`, or being redrawn. `Earth.inspect()` reports the sum. */
  get recompositionsPending(): number {
    let staleLoads = 0

    for (const work of this.loadingRegions.values()) if (work.stale) staleLoads++

    return this.staleRegions.size + this.recompositions.size + staleLoads
  }

  /** Whether `dispose` was called. */
  get isDisposed(): boolean {
    return this.disposed
  }

  /** Stops the worker and frees every texture and mesh. Call after removing the layer. */
  dispose(): void {
    this.disposed = true
    this.resolveBackendReady() // queries waiting for the style give up
    this.screenSymbols?.dispose()
    this.extrusions?.dispose()
    this.unsubscribe?.()
    this.removeStyleDataListener?.()
    this.removeStyleDataListener = null
    this.unsubscribe = null
    this.detachSourceQueries?.()
    this.detachSourceQueries = null
    this.unsubscribeLayerTypes?.()
    this.unsubscribeLayerTypes = null
    this.styleLayerTypes = null
    this.pruneCustomLayerTypes()
    this.heatmap.dispose()
    this.removeCompileListener?.()
    this.removeCompileListener = null
    this.layerTarget?.dispose()
    this.placeholderLayerTarget.dispose()
    this.regions.dispose()
    this.buckets.dispose()
    this.backend?.dispose()
    this.backend = null
    this.scratch?.dispose()
    this.atlas.dispose()
    this.imageAtlas.dispose()
    const { blurred, ...sharp } = this.shapeMaterials

    for (const material of [...Object.values(sharp), ...Object.values(blurred ?? {})]) material?.dispose()

    this.backgroundPattern.material.dispose()
    this.backgroundPatternMesh.geometry.dispose()
    this.featureColors.dispose()
    this.rasterLayers.dispose()
    this.textMaterial.dispose()
    this.backgroundMaterial.dispose()
    this.background.geometry.dispose()
  }
}
