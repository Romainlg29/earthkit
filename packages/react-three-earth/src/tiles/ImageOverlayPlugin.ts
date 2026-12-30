// Adapted from takram three-geospatial (MIT, (c) 2024 Shota Matsuda), storybook-webgpu at b012ad06.
// Extends 3DTilesRendererJS's ImageOverlayPlugin (Apache-2.0, (c) NASA-AMMOS and contributors), v0.5.4.
import { ImageOverlayPlugin as ImageOverlayPluginBase } from '3d-tiles-renderer/three/plugins'
import {
  BufferAttribute,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  type BufferGeometry,
  type Color,
  type Object3D,
  type Texture,
  type Vector3,
} from 'three'
import type { NodeMaterial, WebGPURenderer } from 'three/webgpu'

import type { DrapedLayerRegistry, RegisteredDrapedLayer } from '../plugins/drapedLayers.js'
import type { StyleLayerTypeRegistry } from '../plugins/styleLayerTypes.js'
import type { SymbolEffectRegistry } from '../plugins/symbolEffects.js'
import { DrapedLayerOverlay } from './imagery/DrapedLayerOverlay.js'
import { FailedTextureRetry, type FailedTextureHost } from './imagery/FailedTextureRetry.js'
import { GeoreferencedImageOverlay } from './imagery/GeoreferencedImageOverlay.js'
import { ImageryCompositor } from './imagery/ImageryCompositor.js'
import { ImageryStatistics } from './imagery/ImageryStatistics.js'
import { ImagerySplitter } from './imagery/ImagerySplitter.js'
import type { SplitHost } from './imagery/splitTileForImagery.js'
import { TileSplitQueue } from './imagery/TileSplitQueue.js'
import { isGpuComposedOverlay } from './imagery/XYZImageryOverlay.js'
import { attachTerrainShadings, type TerrainShadingSet } from './terrainMaterialSlots.js'
import { MAXIMUM_TERRAIN_LAYERS, refreshOverlayShaderLayers, wrapOverlaysNodeMaterial, type OverlayShaderLayers } from './wrapOverlaysNodeMaterial.js'

/** An overlay that draws custom style layer types and symbol effects (`MapStyleOverlay`). */
interface StyleLayerTypeConsumer {
  setStyleLayerTypes(registry: StyleLayerTypeRegistry | null): void
  setSymbolEffects(registry: SymbolEffectRegistry | null): void
}

const isStyleLayerTypeConsumer = (overlay: unknown): overlay is StyleLayerTypeConsumer => {
  return typeof (overlay as Partial<StyleLayerTypeConsumer> | null)?.setStyleLayerTypes === 'function'
}

interface ImageOverlay {
  color: Color
  opacity: number
  alphaMask: boolean
  alphaInvert: boolean
  /** The layer's texture holds premultiplied colour (a draped layer with `premultipliedAlpha`). Default: false. */
  premultipliedAlpha?: boolean
  /** The part of the canvas the layer keeps (`Imagery.screenClip`, from `screenClipPlane`). Default: all of it. */
  screenClipPlane?: Vector3
  /** How brightly the layer shines at night, in place of its colour (`Imagery.nightLights`). Default: null, an ordinary layer. */
  nightLights?: number | null
}

/**
 * The textures and layers that a terrain material's imagery nodes read: one slot per overlay.
 */
export interface OverlayParams {
  layerMaps: { value: Array<Texture | null> }
  /** Null while the slot's overlay loads on this tile (one added or moved at runtime). */
  layerInfo: { value: Array<ImageOverlay | null> }
}

/**
 * Options of `ImageOverlayPlugin`: its overlays, tile texture size and composition budget.
 */
export interface ImageOverlayPluginOptions {
  /** Overlays to start with. More can be added with `addOverlay`. Default: none. */
  overlays?: object[]
  /** Size of each terrain tile's composed overlay texture, in pixels. Default: 256. */
  resolutionPixels?: number
  /** Split terrain tiles along imagery tile boundaries when imagery has more detail. Default: true. */
  enableTileSplitting?: boolean
  /** Main-thread time GPU composition may spend per frame, in milliseconds. Default: 2. */
  compositionBudgetMilliseconds?: number
  /** The terrain's shadings (plugins), handed to every tile material it wraps, split tiles' clones included. Default: none. */
  shadings?: TerrainShadingSet | null
}

/** Upstream private methods this class wraps (pinned to 3d-tiles-renderer 0.5.x). */
interface UpstreamInternals {
  addOverlay(overlay: object, order?: number | null): void
  deleteOverlay(overlay: object): void
  dispose(): void
  init(tiles: object): void
  _updateLayers(tile: object): void
  disposeTile(tile: object): void
  _initTileSceneOverlayInfo(scene: Object3D, tile: object, overlay?: object | object[]): Promise<unknown>
  expandVirtualChildren(scene: Object3D, tile: object): Promise<void>
}

/** Upstream's `load-error` event. */
interface OverlayLoadError {
  tile: object
  /** The overlay whose texture failed; none for a terrain tile. */
  overlay?: object
  error: unknown
}

/** The events of the tiles renderer the plugin is registered with. */
interface TilesEvents {
  dispatchEvent(event: { type: string }): void
  addEventListener(type: 'load-error', listener: (event: OverlayLoadError) => void): void
  removeEventListener(type: 'load-error', listener: (event: OverlayLoadError) => void): void
}

const upstream = ImageOverlayPluginBase.prototype as unknown as UpstreamInternals

/**
 * Draped layers draw above every imagery overlay: their order starts here, far above what imagery layers reach
 * (they count up from 0 by one per overlay added).
 */
const DRAPED_LAYER_ORDER_START = 1_000_000_000

const terrainFullError = (what: string): Error => {
  return new Error(
    `The terrain has no layer slot left for this ${what}: imagery sources and draped layers share ${MAXIMUM_TERRAIN_LAYERS}. ` +
      'Remove an imagery source or a draped layer first, or merge sources into one MapStyleSource.',
  )
}

/**
 * 3DTilesRenderer's `ImageOverlayPlugin`, for `WebGPURenderer`: the material patch is a TSL `colorNode`; overlays that
 * accept a compositor (`XYZImageryOverlay`) compose each terrain tile's texture on the GPU (call `composeImagery` once per
 * frame to draw the queued ones); `statistics` counts the imagery work left on the main thread, per frame.
 *
 * Relies on the base class's `_wrapMaterials`, `_updateLayers`, `_initTileSceneOverlayInfo`, `_getSplitVectors`,
 * `expandVirtualChildren` (ported, with its private keys) and `meshParams` internals: pinned to 3d-tiles-renderer 0.5.x.
 *
 * @example
 * ```ts
 * import { EarthTilesRenderer, ImageOverlayPlugin, XYZImageryOverlay } from '@earthkit/globe/tiles'
 *
 * declare const tiles: EarthTilesRenderer
 *
 * // Imagery drawn over terrain tiles, composed on the GPU; Terrain registers one and `<Imagery>` fills it.
 * const overlays = new ImageOverlayPlugin({ resolutionPixels: 256, compositionBudgetMilliseconds: 2 })
 * tiles.registerPlugin(overlays)
 * overlays.addOverlay(new XYZImageryOverlay({ url: 'https://example.com/imagery/{z}/{x}/{y}.png', levels: 18, projection: 'EPSG:3857' }))
 * ```
 */
export class ImageOverlayPlugin extends ImageOverlayPluginBase implements OverlayShaderLayers {
  declare meshParams: WeakMap<Object3D, OverlayParams>
  /** Upstream's tiles with overlay state. */
  declare processedTiles: Set<{ engineData?: { scene?: Object3D | null } }>
  declare tiles: TilesEvents | null
  /** Upstream's per-overlay state; only `order` is read here. */
  declare overlayInfo: Map<object, { order: number }>
  declare overlays: object[]
  /** Upstream's job queue, null until `init`. */
  declare processQueue: object | null
  /** Upstream's per-tile abort controllers: a tile has one from its processing until it is disposed. */
  declare tileControllers: Map<object, AbortController>
  /** Upstream's tiles being processed, with their scene (their `engineData.scene` is set once processing ends). */
  declare pendingTiles: Map<object, Object3D>
  /** Draws composite overlay textures on the GPU. Shared by every GPU-composed overlay of this plugin. */
  readonly compositor: ImageryCompositor
  /** Main-thread imagery work, per frame and in total. */
  readonly statistics = new ImageryStatistics()
  protected readonly shadings: TerrainShadingSet | null
  protected readonly failedTextures = new FailedTextureRetry(this as unknown as FailedTextureHost, tile => this.showRestored(tile))
  /** Upstream reports a terrain tile's own failure with the same event, without an overlay. */
  protected readonly onLoadError = ({ tile, overlay, error }: OverlayLoadError): void => {
    if (overlay !== undefined) this.failedTextures.report(tile, overlay, error)
  }

  /** The layer count every tile shader is built for now (`OverlayShaderLayers`). */
  protected shaderLayers = 0
  /** A larger count waiting for its shaders to compile, or 0. */
  protected wantedShaderLayers = 0
  /**
   * Asked, with the count, when a tile needs more layers than the shaders are built for. True grows the count at once
   * (before the terrain has drawn: its tiles compile in the background); false keeps it until `takeWantedShaderLayers`,
   * once the owner has compiled the shaders for it (`Terrain` does). Default: grow at once.
   */
  onShaderLayersWanted: ((layerCount: number) => boolean) | null = null

  constructor({ compositionBudgetMilliseconds, resolutionPixels, overlays = [], enableTileSplitting, shadings = null }: ImageOverlayPluginOptions = {}) {
    const options = { resolution: resolutionPixels, enableTileSplitting, overlays: [], renderer: null as never }

    super(options as ConstructorParameters<typeof ImageOverlayPluginBase>[0])
    this.shadings = shadings
    this.compositor = new ImageryCompositor({ budgetMilliseconds: compositionBudgetMilliseconds })
    this.compositor.onQueued = () => this.requestUpdate()
    // Added here, not by the base constructor, so they get the compositor.
    for (const overlay of overlays) this.addOverlay(overlay as never)
  }

  /**
   * Ends the statistics frame, splits waiting tiles, then draws queued compositions, each within a budget. Call once per frame,
   * before rendering the scene. While compositions remain, it asks for another frame (`needs-update`).
   */
  composeImagery(renderer: WebGPURenderer): void {
    this.statistics.endFrame()
    // The split tiles are selected, and any left split, by the next update.
    if (this.splits.run()) this.requestUpdate()

    const startMilliseconds = performance.now()
    const count = this.compositor.render(renderer)

    if (count === 0) return

    this.statistics.addTime('compositionMilliseconds', performance.now() - startMilliseconds)
    this.statistics.addTilesComposited(count)
    this.tiles?.dispatchEvent({ type: 'needs-render' })
    if (this.compositor.pendingCount > 0) this.requestUpdate()
  }

  /** Asks the host for another `TilesRenderer.update` (a frame), for hosts that render on demand. */
  protected requestUpdate(): void {
    this.tiles?.dispatchEvent({ type: 'needs-update' })
  }

  protected styleLayerTypes: StyleLayerTypeRegistry | null = null
  protected readonly styleLayerOverlays = new Set<StyleLayerTypeConsumer>()

  /** Hands the custom style layer types (plugins) to the overlays that draw style layers, now and later. */
  setStyleLayerTypes(registry: StyleLayerTypeRegistry | null): void {
    this.styleLayerTypes = registry
    for (const overlay of this.styleLayerOverlays) overlay.setStyleLayerTypes(registry)
  }

  protected symbolEffects: SymbolEffectRegistry | null = null

  /** Hands the symbol effects (plugins) to the overlays that draw labels, now and later. */
  setSymbolEffects(registry: SymbolEffectRegistry | null): void {
    this.symbolEffects = registry
    for (const overlay of this.styleLayerOverlays) overlay.setSymbolEffects(registry)
  }

  protected drapedLayers: DrapedLayerRegistry | null = null
  protected unsubscribeDrapedLayers: (() => void) | null = null
  protected readonly drapedLayerOverlays = new Map<RegisteredDrapedLayer, DrapedLayerOverlay>()
  /** Layers left out for lack of a slot, reported once each. */
  protected readonly refusedDrapedLayers = new WeakSet<RegisteredDrapedLayer>()
  /** Recounts tile memory once a draped region's target changed size (its tile was counted at the old size). */
  protected readonly recountBytes = (): void => (this.tiles as { recalculateBytesUsed?(): void } | null)?.recalculateBytesUsed?.()

  /** Terrain layer slots left for imagery sources and draped layers (each takes one). */
  get freeLayerSlots(): number {
    return MAXIMUM_TERRAIN_LAYERS - this.overlays.length
  }

  /** Draws the draped layers plugins register (`earth.drapedLayers`) above every imagery overlay, now and later. */
  setDrapedLayers(registry: DrapedLayerRegistry | null): void {
    if (this.drapedLayers === registry) return

    this.unsubscribeDrapedLayers?.()
    this.unsubscribeDrapedLayers = null
    this.drapedLayers = registry
    if (registry !== null) {
      const unsubscribe = registry.subscribe(() => this.syncDrapedLayers())
      // Refuse a layer the terrain has no slot for, at registration, so the plugin gets the error.
      const removeValidator = registry.addValidator(({ id }) => {
        if (this.freeLayerSlots < 1) throw terrainFullError(`draped layer "${id}"`)
      })

      this.unsubscribeDrapedLayers = () => {
        unsubscribe()
        removeValidator()
      }
    }

    this.syncDrapedLayers()
  }

  /** The overlays drawing draped layers, bottom to top. */
  get drapedOverlays(): IterableIterator<DrapedLayerOverlay> {
    return this.drapedLayerOverlays.values()
  }

  /** Draped regions waiting for, or in, a redraw after `invalidate`. Read every frame: no allocation. */
  get drapedRecompositionsPending(): number {
    let count = 0

    for (const overlay of this.drapedLayerOverlays.values()) count += overlay.recompositionsPending

    return count
  }

  protected syncDrapedLayers(): void {
    const layers = new Set(this.drapedLayers?.values() ?? [])

    for (const [layer, overlay] of this.drapedLayerOverlays) {
      if (layers.has(layer)) continue

      this.drapedLayerOverlays.delete(layer)
      this.deleteOverlay(overlay as never)
      overlay.dispose()
    }

    for (const layer of layers) {
      if (this.drapedLayerOverlays.has(layer)) continue

      if (this.freeLayerSlots < 1) {
        // Only on a terrain change: registration refuses layers past the slots.
        if (!this.refusedDrapedLayers.has(layer)) console.error(terrainFullError(`draped layer "${layer.id}"`).message)

        this.refusedDrapedLayers.add(layer)
        continue
      }

      const overlay = new DrapedLayerOverlay(layer)

      overlay.onTargetsResized = this.recountBytes
      this.drapedLayerOverlays.set(layer, overlay)
      this.addOverlay(overlay as never, DRAPED_LAYER_ORDER_START + layer.sequence)
    }
  }

  override addOverlay(overlay: Parameters<ImageOverlayPluginBase['addOverlay']>[0], order?: number): void {
    if (this.overlays.includes(overlay)) return

    if (this.freeLayerSlots < 1) throw terrainFullError(overlay instanceof DrapedLayerOverlay ? `draped layer "${overlay.layer.id}"` : 'imagery source')

    // Imagery counts up below the draped layers, whenever it is added. A georeferenced picture is imagery drawn
    // the way a draped layer is.
    const isImagery = !(overlay instanceof DrapedLayerOverlay) || overlay instanceof GeoreferencedImageOverlay

    if (overlay instanceof GeoreferencedImageOverlay) overlay.onTargetsResized = this.recountBytes

    if (order === undefined && isImagery) {
      order = 0
      for (const other of this.overlays) {
        const otherOrder = this.overlayInfo.get(other)?.order ?? 0

        if (otherOrder < DRAPED_LAYER_ORDER_START) order = Math.max(order, otherOrder + 1)
      }
    }

    if (isGpuComposedOverlay(overlay)) overlay.compositor = this.compositor

    if (isStyleLayerTypeConsumer(overlay)) {
      this.styleLayerOverlays.add(overlay)
      overlay.setStyleLayerTypes(this.styleLayerTypes)
      overlay.setSymbolEffects(this.symbolEffects)
    }

    upstream.addOverlay.call(this, overlay, order ?? null)
  }

  override deleteOverlay(overlay: Parameters<ImageOverlayPluginBase['deleteOverlay']>[0]): void {
    if (this.processQueue === null) {
      // Before the plugin joined a tiles renderer, upstream's clean-up would throw on its missing queue: only unlist it.
      const index = this.overlays.indexOf(overlay)

      if (index !== -1) this.overlays.splice(index, 1)

      this.overlayInfo.delete(overlay)
    } else upstream.deleteOverlay.call(this, overlay)

    if (isStyleLayerTypeConsumer(overlay) && this.styleLayerOverlays.delete(overlay)) {
      overlay.setStyleLayerTypes(null)
      overlay.setSymbolEffects(null)
    }

    if (isGpuComposedOverlay(overlay) && overlay.compositor === this.compositor) overlay.compositor = null
  }

  init(tiles: object): void {
    upstream.init.call(this, tiles)
    this.tiles?.addEventListener('load-error', this.onLoadError)
  }

  /** Shows a tile's texture that failed at first. Upstream splits a tile for its imagery's detail once, when it loads. */
  protected showRestored(tile: object): void {
    this._updateLayers(tile)
    const scene = this.sceneOf(tile)

    if (scene !== null && !this.pendingTiles.has(tile)) void this.expandVirtualChildren(scene, tile)

    this.requestUpdate()
  }

  dispose(): void {
    this.tiles?.removeEventListener('load-error', this.onLoadError)
    this.failedTextures.dispose()
    this.unsubscribeDrapedLayers?.()
    this.unsubscribeDrapedLayers = null
    upstream.dispose.call(this)
    for (const overlay of this.drapedLayerOverlays.values()) overlay.dispose()

    this.drapedLayerOverlays.clear()
    this.compositor.dispose()
    this.splitter.dispose()
  }

  _wrapMaterials(scene: Object3D): void {
    scene.traverse(object => {
      if (object instanceof Mesh) {
        const material = object.material as NodeMaterial

        attachTerrainShadings(material, this.shadings)
        const params = wrapOverlaysNodeMaterial(material, this)

        this.meshParams.set(object, params)
      }
    })
  }

  /** The layer count that tile shaders wait to take (0 for none): what a stand-in compiles before they take it. */
  get pendingShaderLayers(): number {
    return this.wantedShaderLayers
  }

  shaderLayerCount(tileLayerCount: number): number {
    if (tileLayerCount <= this.shaderLayers) return this.shaderLayers

    const wanted = Math.max(this.wantedShaderLayers, tileLayerCount)

    if (wanted === this.wantedShaderLayers) return this.shaderLayers

    this.wantedShaderLayers = wanted
    if (this.onShaderLayersWanted?.(wanted) === false) return this.shaderLayers

    this.takeWantedShaderLayers()

    return this.shaderLayers
  }

  /** Builds every loaded tile's shader for the wanted layer count: call once its stand-ins have compiled. */
  takeWantedShaderLayers(): void {
    if (this.wantedShaderLayers <= this.shaderLayers) return void (this.wantedShaderLayers = 0)

    this.shaderLayers = this.wantedShaderLayers
    this.wantedShaderLayers = 0
    for (const tile of this.processedTiles) {
      tile.engineData?.scene?.traverse(object => {
        if (!this.meshParams.has(object)) return

        padLayerAttributes((object as Mesh).geometry as BufferGeometry, this.shaderLayers)
        refreshOverlayShaderLayers((object as Mesh).material as never)
      })
    }
  }

  _updateLayers(tile: object): void {
    this.statistics.measure('layerSetupMilliseconds', () => {
      const scene = this.sceneOf(tile)

      // Upstream sets a layer's UVs again, and frees the geometry's buffers, unless it finds its own attribute there.
      scene?.traverse(object => {
        if (this.meshParams.has(object)) unpackLayerAttributes((object as Mesh).geometry as BufferGeometry)
      })
      upstream._updateLayers.call(this, tile)
      // Upstream sets the length on the parameters' holder, not on its array: without this, a slot a shader keeps after
      // its layer went would still draw the layer, from its released texture.
      const count = this.overlays.length

      scene?.traverse(object => {
        const params = this.meshParams.get(object)

        if (params === undefined) return

        const { layerMaps, layerInfo } = params

        if (layerMaps.value.length > count) layerMaps.value.length = count

        if (layerInfo.value.length > count) layerInfo.value.length = count

        // A slot whose overlay is still loading on this tile keeps what it held before the layers moved (a layer
        // removed below it, one inserted): empty it until its own overlay fills it.
        for (let index = 0; index < layerInfo.value.length; index++) {
          if (layerInfo.value[index] === this.overlays[index]) continue

          layerInfo.value[index] = null
          layerMaps.value[index] = null
        }

        padLayerAttributes((object as Mesh).geometry as BufferGeometry, this.shaderLayers)
      })
    })
  }

  /**
   * The tile's scene: upstream processes a loading tile (and calls `_updateLayers` for it) before the tiles renderer sets
   * its `engineData.scene`, keeping the scene in `pendingTiles` meanwhile.
   */
  protected sceneOf(tile: object): Object3D | null {
    return this.pendingTiles.get(tile) ?? (tile as { engineData?: { scene?: Object3D | null } }).engineData?.scene ?? null
  }

  // Measures the synchronous part only: once the overlay is ready, that is the per-vertex layer UV
  // generation. With an array, upstream calls this method again for each overlay, which is measured there.
  _initTileSceneOverlayInfo(scene: Object3D | null, tile: object, overlay?: object | object[]): Promise<unknown> {
    // An overlay added while the tile loads: upstream passes its `engineData.scene`, not set yet.
    scene ??= this.pendingTiles.get(tile) ?? null
    // Upstream reads the tile's controller and scene without checking: a tile unloaded before an overlay added at runtime
    // reached it has neither, and upstream's rejection would surface as an unhandled error.
    if (scene === null || scene === undefined || !this.tileControllers.has(tile)) return Promise.resolve()

    if (overlay === undefined || Array.isArray(overlay)) return upstream._initTileSceneOverlayInfo.call(this, scene, tile, overlay)

    return this.statistics.measure('layerSetupMilliseconds', () => upstream._initTileSceneOverlayInfo.call(this, scene, tile, overlay))
  }

  /** Splits tiles for their imagery: in a worker once `deferSplits` was called. */
  protected readonly splitter = new ImagerySplitter({
    measure: work => this.statistics.measure('tileSplittingMilliseconds', work),
    onSettled: () => {
      this.splits.run()
      this.requestUpdate()
    },
    expandVirtualChildren: upstream.expandVirtualChildren,
  })

  /** The tiles to split, once `deferSplits` was called. */
  protected readonly splits = new TileSplitQueue(
    (scene, tile, deferred) => this.splitter.split(this as unknown as SplitHost, scene, tile, deferred),
    undefined,
    () => this.splitter.canStart,
  )

  /** Splits tiles over the frames from now on: the first view has loaded, and the camera may be moving. */
  deferSplits(): void {
    this.splits.defer()
  }

  /** How many loaded tiles still wait to be split for their imagery's detail (`deferSplits`), or are being split in the worker. */
  get splitsPending(): number {
    return this.splits.size + this.splitter.pendingCount
  }

  disposeTile(tile: object): void {
    this.splits.remove(tile)
    this.splitter.cancel(tile)
    upstream.disposeTile.call(this, tile)
  }

  expandVirtualChildren(scene: Object3D, tile: object): Promise<void> {
    if (this.splits.add(scene, tile)) this.requestUpdate()

    return Promise.resolve()
  }
}

/** The layer UVs of a geometry packed into one vertex buffer, and the attributes each slot was copied from. */
interface PackedLayers {
  buffer: InterleavedBuffer
  /** Per slot: the attribute it holds (upstream's), or null for an empty slot (zeros). */
  sources: Array<BufferAttribute | null>
}

const packedLayers = new WeakMap<BufferGeometry, PackedLayers>()

/** Whether the attribute is a slot of the geometry's packed layer UVs. */
const isPackedView = (attribute: unknown, packed: PackedLayers | undefined): boolean => {
  return packed !== undefined && attribute instanceof InterleavedBufferAttribute && attribute.data === packed.buffer
}

/**
 * Gives a tile geometry the layer UVs its shader reads past its own layers (empty slots, skipped in the shader): a tile
 * with fewer layers than the shared count would otherwise build a shader of its own, without them.
 *
 * The layer UVs share one vertex buffer (an interleaved one), whatever the layer count: WebGPU draws with 8 vertex buffers
 * at most and the terrain's own attributes take 4 (`flatPositions.ts` packs three in one), so one buffer per layer would
 * leave room for 4 layers only (the draw fails with a fifth). Repacks only when a slot's attribute changed.
 *
 * @internal
 */
export const padLayerAttributes = (geometry: BufferGeometry, layerCount: number): void => {
  if (layerCount === 0) return

  const packed = packedLayers.get(geometry)
  const sources: Array<BufferAttribute | null> = []
  let changed = packed === undefined || packed.sources.length !== layerCount

  for (let index = 0; index < layerCount; index++) {
    const attribute = geometry.getAttribute(`layer_uv_${index}`)
    const source = isPackedView(attribute, packed) ? (packed!.sources[index] ?? null) : attribute instanceof BufferAttribute ? attribute : null

    if (!changed && packed!.sources[index] !== source) changed = true

    sources.push(source)
  }

  if (!changed) return void setPackedViews(geometry, packed!, layerCount)

  const stride = layerCount * 3
  const array = packLayerSources(sources, geometry.getAttribute('position')?.count ?? 0, stride)
  const next: PackedLayers = { buffer: new InterleavedBuffer(array, stride), sources }

  packedLayers.set(geometry, next)
  setPackedViews(geometry, next, layerCount)
  geometry.dispose()
}

/** The layer UVs of every slot side by side, `stride` floats per vertex; an empty slot's stay zero. */
const packLayerSources = (sources: Array<BufferAttribute | null>, vertexCount: number, stride: number): Float32Array => {
  const array = new Float32Array(vertexCount * stride)

  for (let index = 0; index < sources.length; index++) {
    const source = sources[index]

    if (source === null || source === undefined) continue

    const values = source.array
    const offset = index * 3
    const count = Math.min(vertexCount, source.count)

    for (let vertex = 0; vertex < count; vertex++) {
      const from = vertex * 3
      const to = vertex * stride + offset

      array[to] = values[from]!
      array[to + 1] = values[from + 1]!
      array[to + 2] = values[from + 2]!
    }
  }

  return array
}

const setPackedViews = (geometry: BufferGeometry, packed: PackedLayers, layerCount: number): void => {
  for (let index = 0; index < layerCount; index++) {
    const name = `layer_uv_${index}`
    const current = geometry.getAttribute(name)

    if (current instanceof InterleavedBufferAttribute && current.data === packed.buffer && current.offset === index * 3) continue

    geometry.setAttribute(name, new InterleavedBufferAttribute(packed.buffer, 3, index * 3))
  }
}

/**
 * Puts back the attributes the packed layer UVs were copied from (`padLayerAttributes`), so upstream finds its own and
 * leaves the geometry's buffers alone; the next `padLayerAttributes` packs again, copying only if a slot changed.
 *
 * @internal
 */
export const unpackLayerAttributes = (geometry: BufferGeometry): void => {
  const packed = packedLayers.get(geometry)

  if (packed === undefined) return

  packed.sources.forEach((source, index) => {
    const name = `layer_uv_${index}`

    if (!isPackedView(geometry.getAttribute(name), packed)) return

    if (source === null) geometry.deleteAttribute(name)
    else geometry.attributes[name] = source
  })
}
