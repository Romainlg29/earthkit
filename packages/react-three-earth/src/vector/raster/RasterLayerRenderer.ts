// Main-thread side of raster, hillshade and colour relief layers: draws them into a region of a map style, at
// their place among the vector layers. Each layer type is a handler (`RasterLayerTypeRenderer`) keyed by type.
import {
  DataTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  Mesh,
  NearestFilter,
  NoColorSpace,
  OrthographicCamera,
  PlaneGeometry,
  RedFormat,
  RenderTarget,
  RGBAFormat,
  Scene,
  Texture,
  Vector2,
  Vector4,
} from 'three'
import type { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu'

import { compileInBackground } from '../../core/backgroundCompilation.js'
import type { RasterLayerSummary, RasterLayerType, RasterTileData, TileRequest } from '../worker/types.js'
import type { ColorReliefPaint } from './rasterLayers.js'
import {
  createColorReliefMaterial,
  createElevationCopyMaterial,
  createHillshadeMaterial,
  createNoDataMaterial,
  createRasterMaterial,
  createSlopeMaterial,
  createTileGeometry,
  EQUATORIAL_CIRCUMFERENCE_METERS,
  type ElevationField,
  type RasterMeshValues,
} from './rasterMaterials.js'

/** A raster tile of a region, as `MapStyleOverlay` lists them, with its decoded content. */
export interface RasterRegionTile {
  request: TileRequest
  /** Unwrapped column (may lie outside 0 to 2^z − 1 next to the antimeridian). */
  column: number
  /** Ring tiles around the region: elevation sources read them for the slopes at the region's edge. */
  textOnly: boolean
  /** Index in the region's tile list: the draw order within a layer group. */
  order: number
  raster: RasterTileData
}

/** A mesh to draw in the region pass at `renderOrder` (`group × 10 000 + tile`), like the vector layers'. */
export interface PlacedRasterMesh {
  mesh: Mesh
  renderOrder: number
}

/** One layer to place in a region: its paint at the region's zoom, its material and its source's tiles. */
interface LayerPlacement {
  layer: RasterLayerSummary
  paint: NonNullable<RasterLayerSummary['paintByZoom'][number]>
  material: MeshBasicNodeMaterial
  tiles: readonly RasterRegionTile[]
}

/** What one region draw needs. */
export interface RasterRegion {
  /** The region in normalised Web Mercator (y up): minimum x, minimum y, maximum x, maximum y. */
  range: readonly number[]
  /** The zoom the region is drawn at. */
  level: number
  /** The region texture's size in pixels. */
  resolution: number
  layers: readonly RasterLayerSummary[]
  tiles: readonly RasterRegionTile[]
}

/**
 * Draws a map style's raster layers (`raster`, `hillshade`, `color-relief`) into a region, at their place in the
 * style. Raster tiles are drawn as one quad per tile. Elevation layers read a field built once per region and
 * source: the DEM tiles (with a ring of neighbours) are copied onto the source's own pixel grid with a one-texel
 * border, slopes are computed there, and the layers sample it bilinearly, so slopes match across tile and region
 * edges.
 */
export class RasterLayerRenderer {
  /** Renderers by layer type: a new raster layer type is a new entry, not a branch. */
  protected readonly renderers = new Map<RasterLayerType, { material: MeshBasicNodeMaterial }>()
  protected readonly textures = new Map<RasterTileData, Texture>()
  protected readonly ramps = new Map<string, { key: string; texture: DataTexture; count: number }>()
  protected readonly tileGeometry = createTileGeometry()
  protected readonly regionGeometry = new PlaneGeometry(1, 1).translate(0.5, 0.5, 0)
  protected readonly meshPool: Mesh[] = []
  protected meshesUsed = 0
  protected readonly elevationCopyMaterial = createElevationCopyMaterial()
  protected readonly noDataMaterial = createNoDataMaterial()
  protected readonly slopes = createSlopeMaterial()
  protected readonly elevationScene = new Scene()
  protected readonly elevationCamera = new OrthographicCamera(0, 1, 1, 0, -1, 1)
  protected readonly slopeScene = new Scene()
  protected readonly slopeCamera = new OrthographicCamera(0, 1, 1, 0, -1, 1)
  protected readonly slopeQuad: Mesh
  protected elevationTarget: RenderTarget | null = null
  protected readonly fieldTargets: RenderTarget[] = []

  constructor() {
    this.renderers.set('raster', { material: createRasterMaterial() })
    this.renderers.set('hillshade', { material: createHillshadeMaterial() })
    this.renderers.set('color-relief', { material: createColorReliefMaterial() })
    this.elevationScene.matrixWorldAutoUpdate = true
    this.slopeScene.matrixWorldAutoUpdate = true
    this.slopeQuad = new Mesh(this.regionGeometry, this.slopes.material)
    this.slopeQuad.frustumCulled = false
    // Drawn in `prepareRegion`, inside the region's composition: a skipped draw defers the region (`MapStyleOverlay`).
    for (const material of [this.elevationCopyMaterial, this.noDataMaterial, this.slopes.material]) compileInBackground(material)
  }

  /**
   * Builds the region's raster meshes. Elevation fields are drawn now (their own targets), so call before the region
   * pass sets its render target. The meshes are valid until the next call.
   */
  prepareRegion(renderer: WebGPURenderer, region: RasterRegion): PlacedRasterMesh[] {
    this.meshesUsed = 0
    const placed: PlacedRasterMesh[] = []
    const zoom = Math.min(Math.max(region.level, 0), 24)
    const fields = new Map<string, ElevationField | null>()

    for (const layer of region.layers) {
      const paint = layer.paintByZoom[zoom]

      if (paint == null) continue

      const material = this.renderers.get(layer.type)?.material

      if (material === undefined) continue

      const tiles = region.tiles.filter(tile => tile.request.sourceId === layer.source)
      const placement: LayerPlacement = { layer, paint, material, tiles }

      if (layer.type === 'raster') {
        this.placeRasterTiles(placed, placement, region.range)
        continue
      }

      let field = fields.get(layer.source)

      if (field === undefined) {
        field = this.drawElevationField(renderer, region, tiles, fields.size)
        fields.set(layer.source, field)
      }

      if (field !== null) this.placeElevationLayer(placed, placement, field)
    }

    return placed
  }

  /** One quad per image tile of a `raster` layer. */
  protected placeRasterTiles(placed: PlacedRasterMesh[], { layer, paint, material, tiles }: LayerPlacement, range: readonly number[]): void {
    for (const tile of tiles) {
      if (tile.textOnly || tile.raster.kind !== 'image') continue

      const mesh = this.placeTile(this.nextMesh(material), tile, range)

      mesh.userData.raster = {
        texture: this.textureFor(tile.raster),
        textureSize: new Vector2(tile.raster.width, tile.raster.height),
        paint,
      } satisfies RasterMeshValues
      placed.push({ mesh, renderOrder: layer.group * 10_000 + tile.order })
    }
  }

  /** One region quad of a `hillshade` or `color-relief` layer, reading the source's elevation field. */
  protected placeElevationLayer(placed: PlacedRasterMesh[], { layer, paint, material }: LayerPlacement, field: ElevationField): void {
    const mesh = this.nextMesh(material)

    mesh.geometry = this.regionGeometry
    mesh.position.set(0, 0, 0)
    mesh.scale.set(1, 1, 1)
    const values: RasterMeshValues = { paint, elevation: field }

    if (layer.type === 'color-relief') values.ramp = this.rampFor(layer.id, paint as unknown as ColorReliefPaint)

    mesh.userData.raster = values
    placed.push({ mesh, renderOrder: layer.group * 10_000 })
  }

  /** Frees a raster tile's GPU copy and its decoded image, when its bucket leaves the cache. */
  releaseTile(raster: RasterTileData | null | undefined): void {
    if (raster == null) return

    this.textures.get(raster)?.dispose()
    this.textures.delete(raster)
    if (raster.kind === 'image') raster.image.close?.()
  }

  /** Frees colour ramps of layers that are gone. */
  pruneLayers(layerIds: ReadonlySet<string>): void {
    for (const [id, ramp] of this.ramps) {
      if (layerIds.has(id)) continue

      ramp.texture.dispose()
      this.ramps.delete(id)
    }
  }

  dispose(): void {
    for (const texture of this.textures.values()) texture.dispose()

    this.textures.clear()
    for (const ramp of this.ramps.values()) ramp.texture.dispose()

    this.ramps.clear()
    for (const { material } of this.renderers.values()) material.dispose()

    this.elevationCopyMaterial.dispose()
    this.noDataMaterial.dispose()
    this.slopes.material.dispose()
    this.tileGeometry.dispose()
    this.regionGeometry.dispose()
    this.elevationTarget?.dispose()
    for (const target of this.fieldTargets) target.dispose()
  }

  protected nextMesh(material: MeshBasicNodeMaterial): Mesh {
    let mesh = this.meshPool[this.meshesUsed]

    if (mesh === undefined) {
      mesh = new Mesh(this.tileGeometry, material)
      mesh.frustumCulled = false
      this.meshPool.push(mesh)
    }

    this.meshesUsed++
    mesh.material = material
    mesh.geometry = this.tileGeometry

    return mesh
  }

  /** Places a tile quad in region coordinates (0 to 1, y up), computed in 64-bit here. */
  protected placeTile(mesh: Mesh, tile: RasterRegionTile, range: readonly number[]): Mesh {
    const [minimumX = 0, minimumY = 0, maximumX = 0, maximumY = 0] = range
    const width = maximumX - minimumX
    const height = maximumY - minimumY
    const tileSize = 1 / 2 ** tile.request.z

    mesh.position.set((tile.column * tileSize - minimumX) / width, (1 - tile.request.y * tileSize - minimumY) / height, 0)
    mesh.scale.set(tileSize / width, tileSize / height, 1)

    return mesh
  }

  protected textureFor(raster: RasterTileData): Texture {
    let texture = this.textures.get(raster)

    if (texture !== undefined) return texture

    if (raster.kind === 'image') {
      texture = new Texture(raster.image as unknown as HTMLImageElement)
      texture.colorSpace = NoColorSpace // MapLibre's raster maths run on the sRGB values
      texture.minFilter = LinearFilter
      texture.magFilter = LinearFilter
    } else {
      texture = new DataTexture(raster.elevations, raster.width, raster.height, RedFormat, FloatType)
      texture.minFilter = NearestFilter
      texture.magFilter = NearestFilter
    }

    texture.generateMipmaps = false
    texture.needsUpdate = true
    this.textures.set(raster, texture)

    return texture
  }

  /** The layer's colour ramp as a texture: elevations in row 0, premultiplied sRGB colours in row 1. */
  protected rampFor(layerId: string, paint: ColorReliefPaint): { texture: DataTexture; count: number } {
    const key = JSON.stringify([paint.elevations, paint.colors])
    const existing = this.ramps.get(layerId)

    if (existing?.key === key) return existing

    existing?.texture.dispose()
    const count = paint.elevations.length
    const data = new Float32Array(count * 2 * 4)

    paint.elevations.forEach((elevation, index) => {
      data[index * 4] = elevation
      data.set(paint.colors.slice(index * 4, index * 4 + 4), (count + index) * 4)
    })
    const texture = new DataTexture(data, count, 2, RGBAFormat, FloatType)

    texture.minFilter = NearestFilter
    texture.magFilter = NearestFilter
    texture.needsUpdate = true
    const ramp = { key, texture, count }

    this.ramps.set(layerId, ramp)

    return ramp
  }

  /**
   * Draws a region's elevation field for one source: null when the source has no tile there. The grid is the source's
   * pixel grid (every `stride`-th pixel when the region spans more pixels than its own texture), so its values do not
   * depend on the region, and two regions sharing an edge sample the same slopes along it.
   */
  protected drawElevationField(renderer: WebGPURenderer, region: RasterRegion, tiles: readonly RasterRegionTile[], index: number): ElevationField | null {
    const elevationTiles = tiles.filter(tile => tile.raster.kind === 'dem')
    const first = elevationTiles[0]

    if (first === undefined) return null

    const [minimumX = 0, minimumY = 0, maximumX = 0, maximumY = 0] = region.range
    const width = maximumX - minimumX
    const height = maximumY - minimumY
    const size = region.resolution + 4
    const grid = elevationFieldGrid(region.range, region.resolution, first.request.z, first.raster.width)
    const { step, offset, firstColumn, lastColumn, firstRow, lastRow } = grid

    if (lastColumn - firstColumn + 3 > size || lastRow - firstRow + 3 > size) return null

    // 1. Elevations on the grid, with a one-texel border, from the DEM tiles (ring included).
    const elevationTarget = this.getElevationTarget(size)
    const camera = this.prepareElevationScene(region.range, grid, size)

    for (const tile of elevationTiles) {
      if (tile.raster.kind !== 'dem') continue

      const mesh = this.placeTile(this.nextMesh(this.elevationCopyMaterial), tile, region.range)

      mesh.userData.raster = {
        texture: this.textureFor(tile.raster),
        textureSize: new Vector2(tile.raster.width, tile.raster.height),
      } satisfies RasterMeshValues
      mesh.renderOrder = 0
      this.elevationScene.add(mesh)
    }

    try {
      renderer.setRenderTarget(elevationTarget)
      renderer.render(this.elevationScene, camera)
    } finally {
      this.elevationScene.clear()
    }

    // 2. Slopes, elevation and coverage at each grid point of the field.
    const field = this.getFieldTarget(index, size)

    this.slopes.elevationGrid.value = elevationTarget.texture
    this.slopes.size.value = size
    this.slopes.top.value = firstRow * step + offset
    this.slopes.step.value = step
    this.slopes.meters.value = step * EQUATORIAL_CIRCUMFERENCE_METERS
    this.slopeScene.add(this.slopeQuad)
    try {
      renderer.setRenderTarget(field)
      renderer.render(this.slopeScene, this.slopeCamera)
    } finally {
      this.slopeScene.clear()
    }

    // Region coordinates to field texture coordinates (v from the top), in 64-bit here.
    const mapping = new Vector4(
      width / (step * size),
      ((minimumX - offset) / step - firstColumn + 0.5) / size,
      -height / (step * size),
      ((1 - minimumY - offset) / step - firstRow + 0.5) / size,
    )

    return { texture: field.texture, mapping, size }
  }

  /** Frames the elevation grid (with its one-texel border) in the elevation camera, and adds the "no data" quad under it to the elevation scene. */
  protected prepareElevationScene(range: readonly number[], grid: ReturnType<typeof elevationFieldGrid>, size: number): OrthographicCamera {
    const [minimumX = 0, minimumY = 0, maximumX = 0, maximumY = 0] = range
    const width = maximumX - minimumX
    const height = maximumY - minimumY
    const { step, offset, firstColumn, firstRow } = grid
    const left = ((firstColumn - 1) * step + offset - minimumX) / width - step / width / 2
    const top = (1 - ((firstRow - 1) * step + offset) - minimumY) / height + step / height / 2
    const camera = this.elevationCamera

    camera.left = left
    camera.right = left + (size * step) / width
    camera.top = top
    camera.bottom = top - (size * step) / height
    camera.updateProjectionMatrix()
    const noData = this.nextMesh(this.noDataMaterial)

    noData.geometry = this.regionGeometry
    noData.position.set(camera.left, camera.bottom, 0)
    noData.scale.set(camera.right - camera.left, camera.top - camera.bottom, 1)
    noData.renderOrder = -1
    this.elevationScene.add(noData)

    return camera
  }

  /** The elevation grid: 32-bit float (slopes need centimetres at any height), sampled at texel centres only. */
  protected getElevationTarget(size: number): RenderTarget {
    if (this.elevationTarget?.width === size) return this.elevationTarget

    this.elevationTarget?.dispose()
    this.elevationTarget = new RenderTarget(size, size, {
      type: FloatType,
      format: RedFormat,
      colorSpace: LinearSRGBColorSpace,
      depthBuffer: false,
      generateMipmaps: false,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
    })
    this.elevationTarget.texture.name = 'MapStyleElevationGrid'

    return this.elevationTarget
  }

  /** A field target per elevation source of the region (usually one): half float, filtered (slopes and elevation). */
  protected getFieldTarget(index: number, size: number): RenderTarget {
    const existing = this.fieldTargets[index]

    if (existing?.width === size) return existing

    existing?.dispose()
    const target = new RenderTarget(size, size, {
      type: HalfFloatType,
      colorSpace: LinearSRGBColorSpace,
      depthBuffer: false,
      generateMipmaps: false,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
    })

    target.texture.name = 'MapStyleElevationField'
    this.fieldTargets[index] = target

    return target
  }
}

/**
 * The grid of a region's elevation field: the source's pixel centres (every `stride`-th, a power of two, so the region
 * fits its texture), as indices in x from the west and in t = 1 − y from the north. Bilinear samples inside the
 * region need the grid points around it, so the range is rounded outwards.
 */
export const elevationFieldGrid = (range: readonly number[], resolution: number, tileZoom: number, tilePixels: number) => {
  const [minimumX = 0, minimumY = 0, maximumX = 0, maximumY = 0] = range
  const pixel = 1 / (2 ** tileZoom * tilePixels)
  const pixelsAcross = Math.max(maximumX - minimumX, maximumY - minimumY) / pixel
  const stride = 2 ** Math.max(0, Math.ceil(Math.log2(pixelsAcross / resolution) - 1e-9))
  const step = stride * pixel
  const offset = pixel / 2

  return {
    stride,
    step,
    offset,
    firstColumn: Math.floor((minimumX - offset) / step),
    lastColumn: Math.ceil((maximumX - offset) / step),
    firstRow: Math.floor((1 - maximumY - offset) / step),
    lastRow: Math.ceil((1 - minimumY - offset) / step),
  }
}
