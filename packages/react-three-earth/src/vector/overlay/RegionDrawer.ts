import { type Material, type Mesh, LinearFilter, OrthographicCamera, RenderTarget, Scene, SRGBColorSpace } from 'three'
import type { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu'

import { backgroundDrawsSkipped, compileInBackground, compilesInBackground, onBackgroundCompilationSettled } from '../../core/backgroundCompilation.js'
import { COMPOSITION_DEFERRED, type ImageryCompositor } from '../../tiles/imagery/ImageryCompositor.js'
import { setCustomLayerDrawValues } from '../customLayerMaterials.js'
import type { RasterLayerRenderer, RasterRegionTile } from '../raster/RasterLayerRenderer.js'
import {
  BucketMeshes,
  createBackgroundMaterial,
  createBackgroundPatternMaterial,
  createTextMaterial,
  type FeatureColorTexture,
  type GlyphAtlasTexture,
  type ImageAtlasTexture,
  type ShapeMaterials,
} from '../VectorTileMeshes.js'
import { TILE_EXTENT, TILE_SIZE_PIXELS, type BackgroundPattern, type MapStyleSummary } from '../worker/types.js'
import {
  createOverlayShapeMaterials,
  createRegionQuad,
  type CustomLayerType,
  type LoadedBucket,
  type RegionContents,
  type RegionDraw,
  type RegionTile,
} from '../mapStyleOverlaySupport.js'
import { OffscreenLayerPasses } from './OffscreenLayerPasses.js'
import type { StyleLayerTypes } from './StyleLayerTypes.js'

/** What a `RegionDrawer` reads from its overlay. */
export interface RegionDrawerOptions {
  /** The overlay: its style summary when a region draws, and whether it was disposed. */
  overlay: { readonly summary: MapStyleSummary | null; readonly isDisposed: boolean }
  atlas: GlyphAtlasTexture
  featureColors: FeatureColorTexture
  imageAtlas: ImageAtlasTexture
  layerTypes: StyleLayerTypes
  rasterLayers: RasterLayerRenderer
}

const modulo = (value: number, modulus: number): number => ((value % modulus) + modulus) % modulus

/**
 * Draws a `MapStyleOverlay` region into its texture: the style's background, its tiles' shapes, labels and custom
 * layers, and its raster layers, through a multisampled scratch target, deferring while a shader compiles.
 *
 * @internal
 */
export class RegionDrawer {
  /** Shape materials by bucket kind: with or without patterns, with or without colour slots. */
  protected readonly shapeMaterials: ShapeMaterials

  protected readonly textMaterial: MeshBasicNodeMaterial

  protected readonly backgroundPattern: ReturnType<typeof createBackgroundPatternMaterial>

  protected readonly backgroundPatternMesh: Mesh

  protected readonly background: ReturnType<typeof createBackgroundMaterial> & { mesh: Mesh }

  protected readonly scene = new Scene()

  protected readonly camera = new OrthographicCamera(0, 1, 1, 0, -1, 1)

  protected scratch: RenderTarget | null = null
  /** Whether the renderer made the scratch target's textures (at its first draw). */
  protected scratchAllocated = false

  protected readonly offscreen = new OffscreenLayerPasses(this.scene, this.camera)

  /** A region skipped a draw whose shader still compiles: regions wait (`COMPOSITION_DEFERRED`) until a compile settles. */
  protected waitingForCompile = false

  protected removeCompileListener: (() => void) | null = null

  constructor(protected readonly options: RegionDrawerOptions) {
    const { atlas, featureColors, imageAtlas } = options
    const background = createBackgroundMaterial()

    this.textMaterial = createTextMaterial(atlas)
    this.shapeMaterials = createOverlayShapeMaterials(featureColors, imageAtlas)
    this.backgroundPattern = createBackgroundPatternMaterial(imageAtlas)
    this.backgroundPatternMesh = createRegionQuad(this.backgroundPattern.material, -1)
    this.background = { ...background, mesh: createRegionQuad(background.material, -2) }
    this.scene.matrixWorldAutoUpdate = true
  }

  /** Draws a region: its background, tiles and raster layers, then renders them into `output`. */
  draw(renderer: WebGPURenderer, compositor: ImageryCompositor, output: RenderTarget, region: RegionContents): void | typeof COMPOSITION_DEFERRED {
    // A shader still compiles: every region waits, without placing anything.
    if (this.waitingForCompile) return COMPOSITION_DEFERRED

    const { atlas, featureColors, imageAtlas, layerTypes } = this.options
    const draw: RegionDraw = { ...region, placed: [], skippedBefore: 0 }

    layerTypes.heatmap.setLayers(this.options.overlay.summary?.heatmapLayers)
    atlas.upload()
    featureColors.upload()
    imageAtlas.upload()
    this.addBackground(draw.range, draw.level)
    const placements = new Map<LoadedBucket, number>()

    for (let order = 0; order < draw.tiles.length; order++) this.placeTileMeshes(draw, order, placements)

    // From here, a draw skipped while its shader compiles (elevation fields included) defers the region.
    draw.skippedBefore = backgroundDrawsSkipped()
    this.placeRasterMeshes(renderer, draw, output.width)
    for (const { mesh, offscreen } of draw.placed) if (offscreen === null) this.scene.add(mesh)

    return this.renderRegion(renderer, compositor, output, draw)
  }

  /** Adds the style's background colour and pattern at the region's zoom to the region scene. */
  protected addBackground(range: readonly number[], level: number): void {
    const summary = this.options.overlay.summary
    const backgrounds = summary?.backgroundByZoom ?? []
    const background = backgrounds[Math.min(level, backgrounds.length - 1)] ?? null
    const patterns = summary?.backgroundPatternByZoom ?? []
    const pattern = patterns[Math.min(level, patterns.length - 1)] ?? null

    if (background !== null) {
      this.background.color.set(background[0] / 255, background[1] / 255, background[2] / 255, background[3] / 255)
      this.scene.add(this.background.mesh)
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

    const meshes = (loaded.meshes ??= new BucketMeshes(loaded.bucket, this.shapeMaterials, this.textMaterial))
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
      const mesh = meshes.placement(source, placement)

      mesh.position.set((tile.column * tileSize - minimumX) / width, (1 - y * tileSize - minimumY) / height, 0)
      mesh.scale.set(tileSize / width / TILE_EXTENT, -tileSize / height / TILE_EXTENT, 1)
      mesh.renderOrder = renderOrder
      draw.placed.push({ mesh, renderOrder, offscreen, ...(layerId !== undefined ? { layerId } : {}) })

      return mesh
    }

    if (!tile.textOnly) for (const { group, mesh } of meshes.shapes) place(mesh, group * 10_000 + order)

    this.placeCustomLayers(meshes, tile, draw.level, (mesh, group, type, layerId) =>
      place(mesh, group * 10_000 + order, type.definition.offscreen === undefined ? null : type, layerId),
    )

    if (meshes.text !== null) place(meshes.text, 100_000_000 + order)
  }

  /** Places a tile's custom layer meshes with `place`, with their material and per-layer values. */
  protected placeCustomLayers(
    meshes: BucketMeshes,
    tile: RegionTile,
    level: number,
    place: (mesh: Mesh, group: number, type: CustomLayerType, layerId: string) => Mesh,
  ): void {
    for (const { layerId, layerType, group, mesh } of meshes.custom) {
      const type = this.options.layerTypes.get(layerType, this.background.mesh.geometry, this.offscreen.layerTexture)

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

    const rasterLayers = this.options.overlay.summary?.rasterLayers ?? []

    if (rasterLayers.length === 0 || rasterTiles.length === 0) return

    const { range, level } = draw
    const prepared = this.options.rasterLayers.prepareRegion(renderer, { range, level, resolution, layers: rasterLayers, tiles: rasterTiles })

    for (const { mesh, renderOrder } of prepared) {
      mesh.renderOrder = renderOrder
      draw.placed.push({ mesh, renderOrder, offscreen: null })
    }
  }

  /** Renders the region scene into the output, through the scratch target; defers when a shader still compiles. */
  protected renderRegion(renderer: WebGPURenderer, compositor: ImageryCompositor, output: RenderTarget, draw: RegionDraw): void | typeof COMPOSITION_DEFERRED {
    const { scene } = this
    const { placed } = draw

    try {
      if (scene.children.length === 0 && placed.length === 0) {
        renderer.setRenderTarget(output)
        renderer.clear()

        return
      }

      this.markForBackgroundCompile(placed)
      const scratch = this.getScratch(output.width)

      const drawnInParts = placed.some(entry => entry.offscreen !== null)

      // Drawn in one pass, the samples are not needed once resolved: writing them back would cost 16 bytes a pixel. Not on
      // the first draw: three would allocate them for that alone, and a region drawn in parts reads them back.
      scratch.storeMultisampledColorBuffer = drawnInParts || !this.scratchAllocated
      this.scratchAllocated = true
      renderer.setRenderTarget(scratch)
      if (drawnInParts) this.offscreen.render(renderer, scratch, placed, draw.level)
      else renderer.render(scene, this.camera)

      if (backgroundDrawsSkipped() !== draw.skippedBefore) {
        this.waitForCompile(compositor)

        return COMPOSITION_DEFERRED // the output keeps what it held
      }

      compositor.copyTexture(renderer, scratch.texture, output)
    } finally {
      scene.clear()
    }
  }

  /**
   * Marks the materials a region draws with (the first fill, line, text, raster or heatmap layer, or one whose shader
   * changed) to compile in the background: the renderer skips their draws until ready instead of stalling the frame for
   * tens to hundreds of milliseconds per shader, and the region draws again once they are.
   */
  protected markForBackgroundCompile(placed: RegionDraw['placed']): void {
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
      if (!this.options.overlay.isDisposed) compositor.onQueued?.()
    })
  }

  /**
   * Points the background pattern at a region: `pixelRatio` image pixels per map pixel at the region's zoom,
   * anchored to the world's top-left corner like fill patterns. The offset is reduced in 64-bit here.
   */
  protected setBackgroundPattern({ rectangle, opacity }: BackgroundPattern, range: readonly number[], level: number): void {
    const [minimumX = 0, minimumY = 0, maximumX = 0, maximumY = 0] = range
    const imagePixelsAcrossWorld = TILE_SIZE_PIXELS * 2 ** level * rectangle.pixelRatio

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
    this.scratchAllocated = false

    return this.scratch
  }

  /** Frees the targets, materials and quads; stops waiting for a compile. */
  dispose(): void {
    this.removeCompileListener?.()
    this.removeCompileListener = null
    this.offscreen.dispose()
    this.scratch?.dispose()
    const { blurred, ...sharp } = this.shapeMaterials

    for (const material of [...Object.values(sharp), ...Object.values(blurred ?? {})]) material?.dispose()

    this.backgroundPattern.material.dispose()
    this.backgroundPatternMesh.geometry.dispose()
    this.textMaterial.dispose()
    this.background.material.dispose()
    this.background.mesh.geometry.dispose()
  }
}
