import type { Mesh } from 'three'
import { HalfFloatType, type Material, LinearFilter, LinearSRGBColorSpace, RenderTarget, SRGBColorSpace } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

import { COMPOSITION_DEFERRED, type ImageryCompositor } from '../tiles/imagery/ImageryCompositor.js'
import { backgroundDrawsSkipped, compileInBackground, compilesInBackground, onBackgroundCompilationSettled } from '../core/backgroundCompilation.js'
import { setCustomLayerDrawValues } from './customLayerMaterials.js'
import { BucketMeshes } from './VectorTileMeshes.js'
import type { RasterRegionTile } from './raster/RasterLayerRenderer.js'
import { TILE_EXTENT, TILE_SIZE_PIXELS, type BackgroundPattern } from './worker/types.js'
import { MapStyleOverlayRegions } from './MapStyleOverlayRegions.js'
import {
  type RegionTile,
  type LoadedBucket,
  type RegionWork,
  type Recomposition,
  type CustomLayerType,
  type PlacedMesh,
  type RegionDraw,
  parseRegionKey,
  abortable,
} from './mapStyleOverlaySupport.js'

/** Drawing a region of a `MapStyleOverlay`: its background, tiles, raster layers and offscreen custom layers. */
export abstract class MapStyleOverlayDrawing extends MapStyleOverlayRegions {
  abstract get recompositionsPending(): number

  protected async loadRegion(key: string, signal: AbortSignal): Promise<RenderTarget> {
    const { range, level } = parseRegionKey(key)
    const tiles = this.getRegionTiles(range, level)
    const work: RegionWork = { stale: false }

    this.loadingRegions.set(key, work)
    const leases = this.acquireBuckets(tiles)

    try {
      const buckets = await abortable(Promise.all(tiles.map(tile => leases.get(tile.key)!.promise)), signal)
      const compositor = this.compositor

      if (compositor === null) throw new Error('MapStyleSource: needs the GPU compositor of ImageOverlayPlugin (add it through Terrain).')

      const target = compositor.createTarget(this.resolution)

      target.texture.name = 'MapStyleComposite'
      this.queuedTargets.set(key, target)
      try {
        await compositor.enqueueRender(
          target,
          (renderer, output) => this.drawRegion(renderer, compositor, output, range, level, tiles, buckets),
          signal,
          this.waitedRegions.has(key) ? 'waited' : 'preload',
        )
      } catch (error) {
        target.dispose()

        throw error
      } finally {
        this.queuedTargets.delete(key)
      }

      // Invalidated while loading: show what was drawn now, and redraw it next frame.
      if (work.stale) {
        this.staleRegions.add(key)
        compositor.runBeforeNextRender(this.startRecompositions)
      }

      return target
    } finally {
      if (this.loadingRegions.get(key) === work) this.loadingRegions.delete(key)

      this.waitedRegions.delete(key)
      for (const lease of leases.values()) lease.release()
    }
  }

  /** Redraws a loaded region into its own target, in place, with freshly processed tiles. */
  protected async recomposeRegion(key: string, target: RenderTarget, compositor: ImageryCompositor): Promise<void> {
    const work: Recomposition = { stale: false, target, controller: new AbortController() }

    this.recompositions.set(key, work)
    const { signal } = work.controller
    const { range, level } = parseRegionKey(key)
    const tiles = this.getRegionTiles(range, level)
    const leases = this.acquireBuckets(tiles)

    try {
      const buckets = await abortable(Promise.all(tiles.map(tile => leases.get(tile.key)!.promise)), signal)

      await compositor.enqueueRender(
        target,
        (renderer, output) => this.drawRegion(renderer, compositor, output, range, level, tiles, buckets),
        signal,
        'recomposition',
      )
    } catch (error) {
      if (!signal.aborted) {
        console.warn(
          `MapStyleSource: a region could not be redrawn after invalidate() and keeps its previous content; call invalidate() again to retry. ${(error as Error).message}`,
        )
      }
    } finally {
      for (const lease of leases.values()) lease.release()

      if (this.recompositions.get(key) === work) this.recompositions.delete(key)

      if (work.stale && !signal.aborted && !this.disposed) {
        this.staleRegions.add(key)
        compositor.runBeforeNextRender(this.startRecompositions)
      } else if (this.recompositionsPending === 0) {
        // The last redraw settled after its frame: ask for one more, so `loading` turns false (and `idle` fires) on demand-driven hosts.
        compositor.onQueued?.()
      }
    }
  }

  protected drawRegion(
    renderer: WebGPURenderer,
    compositor: ImageryCompositor,
    output: RenderTarget,
    range: readonly number[],
    level: number,
    tiles: readonly RegionTile[],
    buckets: readonly LoadedBucket[],
  ): void | typeof COMPOSITION_DEFERRED {
    // A shader still compiles: every region waits, without placing anything.
    if (this.waitingForCompile) return COMPOSITION_DEFERRED

    const draw: RegionDraw = { range, level, tiles, buckets, placed: [], skippedBefore: 0 }

    this.heatmap.setLayers(this.summary?.heatmapLayers)
    this.atlas.upload()
    this.featureColors.upload()
    this.imageAtlas.upload()
    this.addBackground(range, level)
    const placements = new Map<LoadedBucket, number>()

    for (let order = 0; order < tiles.length; order++) this.placeTileMeshes(draw, order, placements)

    // From here, a draw skipped while its shader compiles (elevation fields included) defers the region.
    draw.skippedBefore = backgroundDrawsSkipped()
    this.placeRasterMeshes(renderer, draw, output.width)
    for (const { mesh, offscreen } of draw.placed) if (offscreen === null) this.scene.add(mesh)

    return this.renderRegion(renderer, compositor, output, draw)
  }

  /** Adds the style's background colour and pattern at the region's zoom to the region scene. */
  protected addBackground(range: readonly number[], level: number): void {
    const backgrounds = this.summary?.backgroundByZoom ?? []
    const background = backgrounds[Math.min(level, backgrounds.length - 1)] ?? null
    const patterns = this.summary?.backgroundPatternByZoom ?? []
    const pattern = patterns[Math.min(level, patterns.length - 1)] ?? null

    if (background !== null) {
      this.backgroundColor.set(background[0] / 255, background[1] / 255, background[2] / 255, background[3] / 255)
      this.scene.add(this.background)
    }

    if (pattern !== null) {
      this.setBackgroundPattern(pattern, range, level)
      this.scene.add(this.backgroundPatternMesh)
    }
  }

  /** Places one tile's shapes, custom layers and labels in the region. `placements` counts each bucket's placements. */
  protected placeTileMeshes(draw: RegionDraw, order: number, placements: Map<LoadedBucket, number>): void {
    const tile = draw.tiles[order]!
    const loaded = draw.buckets[order]

    if (loaded === null || loaded === undefined) return

    loaded.meshes ??= new BucketMeshes(loaded.bucket, this.shapeMaterials, this.textMaterial)
    const [minimumX = 0, minimumY = 0, maximumX = 0, maximumY = 0] = draw.range
    const width = maximumX - minimumX
    const height = maximumY - minimumY
    // Tile units (y down from the tile's north edge) to the region's 0 to 1 space (y up), in 64-bit here.
    const { z, y } = tile.request
    const tileSize = 1 / 2 ** z
    // Near the antimeridian at low zooms, one bucket is placed at several columns: each needs its own Mesh.
    const placement = placements.get(loaded) ?? 0

    placements.set(loaded, placement + 1)
    const place = (source: Mesh, renderOrder: number, offscreen: CustomLayerType | null = null, layerId?: string) => {
      const mesh = loaded.meshes!.placement(source, placement)

      mesh.position.set((tile.column * tileSize - minimumX) / width, (1 - y * tileSize - minimumY) / height, 0)
      mesh.scale.set(tileSize / width / TILE_EXTENT, -tileSize / height / TILE_EXTENT, 1)
      mesh.renderOrder = renderOrder
      draw.placed.push({ mesh, renderOrder, offscreen, ...(layerId !== undefined ? { layerId } : {}) })

      return mesh
    }

    if (!tile.textOnly) for (const { group, mesh } of loaded.meshes.shapes) place(mesh, group * 10_000 + order)

    this.placeCustomLayers(loaded.meshes, tile, draw.level, (mesh, group, type, layerId) =>
      place(mesh, group * 10_000 + order, type.definition.offscreen === undefined ? null : type, layerId),
    )

    if (loaded.meshes.text !== null) place(loaded.meshes.text, 100_000_000 + order)
  }

  /** Places a tile's custom layer meshes with `place`, with their material and per-layer values. */
  protected placeCustomLayers(
    meshes: BucketMeshes,
    tile: RegionTile,
    level: number,
    place: (mesh: Mesh, group: number, type: CustomLayerType, layerId: string) => Mesh,
  ): void {
    for (const { layerId, layerType, group, mesh } of meshes.custom) {
      const type = this.getCustomLayerType(layerType)

      // Ring tiles only draw the layers that reach past their tile.
      if (type === null || (tile.textOnly && (type.definition.maximumReachPixels ?? 0) === 0)) continue

      const drawn = place(mesh, group, type, layerId)

      drawn.material = type.material!
      setCustomLayerDrawValues(drawn, tile.request.z, level)
      type.prepareDraw?.(drawn, layerId, level)
    }
  }

  /** Places the raster, hillshade and colour relief layers; elevation fields render into their own targets now. */
  protected placeRasterMeshes(renderer: WebGPURenderer, draw: RegionDraw, resolution: number): void {
    const rasterTiles: RasterRegionTile[] = []

    for (const [order, tile] of draw.tiles.entries()) {
      const raster = draw.buckets[order]?.bucket.raster

      if (raster != null) rasterTiles.push({ request: tile.request, column: tile.column, textOnly: tile.textOnly, order, raster })
    }

    const rasterLayers = this.summary?.rasterLayers ?? []

    if (rasterLayers.length === 0 || rasterTiles.length === 0) return

    const { range, level } = draw

    for (const { mesh, renderOrder } of this.rasterLayers.prepareRegion(renderer, { range, level, resolution, layers: rasterLayers, tiles: rasterTiles })) {
      mesh.renderOrder = renderOrder
      draw.placed.push({ mesh, renderOrder, offscreen: null })
    }
  }

  /** Renders the region scene into the output, through the scratch target; defers when a shader still compiles. */
  protected renderRegion(renderer: WebGPURenderer, compositor: ImageryCompositor, output: RenderTarget, draw: RegionDraw): void | typeof COMPOSITION_DEFERRED {
    const { scene } = this
    const { placed } = draw

    try {
      if (scene.children.length > 0 || placed.length > 0) {
        this.markForBackgroundCompile(placed)
        const scratch = this.getScratch(output.width)

        renderer.setRenderTarget(scratch)
        if (placed.some(entry => entry.offscreen !== null)) this.renderWithOffscreenLayers(renderer, scratch, placed, draw.level)
        else renderer.render(scene, this.camera)

        if (backgroundDrawsSkipped() !== draw.skippedBefore) {
          this.waitForCompile(compositor)

          return COMPOSITION_DEFERRED // the output keeps what it held
        }

        compositor.copyTexture(renderer, scratch.texture, output)
      } else {
        renderer.setRenderTarget(output)
        renderer.clear()
      }
    } finally {
      scene.clear()
      this.layerScene.clear()
      this.compositeScene.clear()
    }
  }

  /**
   * Marks the materials a region draws with (the first fill, line, text, raster or heatmap layer, or one whose shader
   * changed) to compile in the background: the renderer skips their draws until ready instead of stalling the frame for
   * tens to hundreds of milliseconds per shader, and `drawRegion` draws the region again once they are.
   */
  protected markForBackgroundCompile(placed: readonly PlacedMesh[]): void {
    const mark = (material: Material): void => {
      if (!compilesInBackground(material)) compileInBackground(material)
    }

    for (const child of this.scene.children) mark((child as Mesh).material as Material)

    for (const { mesh, offscreen } of placed) {
      if (offscreen === null) continue

      mark(mesh.material as Material)
      mark(offscreen.composite!.material as Material)
    }
  }

  /** Holds every region back until a background compile settles, then asks the compositor for a frame. */
  protected waitForCompile(compositor: ImageryCompositor): void {
    this.waitingForCompile = true
    this.removeCompileListener ??= onBackgroundCompilationSettled(() => {
      this.removeCompileListener?.()
      this.removeCompileListener = null
      this.waitingForCompile = false
      if (!this.disposed) compositor.onQueued?.()
    })
  }

  /**
   * Draws the region in passes split at each offscreen layer: what is below it into the scratch, the layer into
   * the layer target (maximum or additive blending), then the target composited over the scratch; and so on.
   */
  protected renderWithOffscreenLayers(renderer: WebGPURenderer, scratch: RenderTarget, placed: readonly PlacedMesh[], level: number): void {
    const scene = this.scene
    // One pass per offscreen layer group (its render orders share `group * 10_000`; a custom layer has a group of its own).
    const passes = new Map<number, { type: CustomLayerType; layerId: string; meshes: Mesh[] }>()

    for (const { mesh, renderOrder, offscreen, layerId = '' } of placed) {
      if (offscreen === null) continue

      const group = Math.floor(renderOrder / 10_000)
      let pass = passes.get(group)

      if (pass === undefined) passes.set(group, (pass = { type: offscreen, layerId, meshes: [] }))

      pass.meshes.push(mesh)
    }

    const layerTarget = this.getLayerTarget(scratch.width)
    const autoClear = renderer.autoClear

    renderer.getClearColor(this.clearColor)
    const clearAlpha = renderer.getClearAlpha()
    const below = (limit: number) => {
      for (const child of scene.children) child.visible = child.renderOrder < limit && child.userData.drawn !== true

      renderer.setRenderTarget(scratch)
      renderer.render(scene, this.camera)
      for (const child of scene.children) if (child.visible) child.userData.drawn = true

      renderer.autoClear = false // later passes draw over the first
    }

    try {
      renderer.autoClear = true
      for (const [group, { type, layerId, meshes }] of [...passes].sort(([first], [second]) => first - second)) {
        below(group * 10_000)
        this.layerScene.clear()
        for (const mesh of meshes) this.layerScene.add(mesh)

        renderer.setRenderTarget(layerTarget)
        renderer.setClearColor(0x000000, 0)
        renderer.clear()
        renderer.render(this.layerScene, this.camera)
        renderer.setClearColor(this.clearColor, clearAlpha)
        this.compositeScene.clear()
        type.prepareComposite?.(type.composite!, layerId, level)
        this.compositeScene.add(type.composite!)
        renderer.setRenderTarget(scratch)
        renderer.render(this.compositeScene, this.camera)
      }

      below(Infinity)
    } finally {
      renderer.autoClear = autoClear
      renderer.setClearColor(this.clearColor, clearAlpha)
      for (const child of scene.children) {
        child.visible = true
        delete child.userData.drawn
      }
    }
  }

  /** The offscreen layers' target: linear, half float (sums and maxima above 1 stay exact), no multisampling. */
  protected getLayerTarget(resolution: number): RenderTarget {
    if (this.layerTarget?.width === resolution) return this.layerTarget

    this.layerTarget?.dispose()
    this.placeholderLayerTarget.dispose()
    this.layerTarget = new RenderTarget(resolution, resolution, {
      type: HalfFloatType,
      colorSpace: LinearSRGBColorSpace,
      depthBuffer: false,
      generateMipmaps: false,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
    })
    this.layerTarget.texture.name = 'MapStyleLayerTarget'
    this.layerTexture.value = this.layerTarget.texture

    return this.layerTarget
  }

  /**
   * Points the background pattern at a region: `pixelRatio` image pixels per map pixel at the region's zoom,
   * anchored to the world's top-left corner like fill patterns. The offset is reduced in 64-bit here.
   */
  protected setBackgroundPattern({ rectangle, opacity }: BackgroundPattern, range: readonly number[], level: number): void {
    const [minimumX = 0, minimumY = 0, maximumX = 0, maximumY = 0] = range
    const imagePixelsAcrossWorld = TILE_SIZE_PIXELS * 2 ** level * rectangle.pixelRatio
    const modulo = (value: number, modulus: number) => ((value % modulus) + modulus) % modulus

    this.backgroundPattern.rectangle.set(rectangle.x, rectangle.y, rectangle.width, rectangle.height)
    this.backgroundPattern.origin.set(
      modulo(minimumX * imagePixelsAcrossWorld, rectangle.width),
      modulo((1 - maximumY) * imagePixelsAcrossWorld, rectangle.height),
    )
    this.backgroundPattern.span.set((maximumX - minimumX) * imagePixelsAcrossWorld, (maximumY - minimumY) * imagePixelsAcrossWorld)
    this.backgroundPattern.opacity.value = opacity
  }

  /** The multisampled target regions are drawn into, then resolved into their own single-sample texture. */
  protected getScratch(resolution: number): RenderTarget {
    if (this.scratch?.width === resolution) return this.scratch

    this.scratch?.dispose()
    this.scratch = new RenderTarget(resolution, resolution, {
      samples: 4,
      colorSpace: SRGBColorSpace,
      depthBuffer: false,
      generateMipmaps: false,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
    })
    this.scratch.texture.name = 'MapStyleScratch'

    return this.scratch
  }
}
