import type { Tile } from '3d-tiles-renderer'
import { GLTFExtensionsPlugin } from '3d-tiles-renderer/three/plugins'
import { MathUtils, Matrix4, Sphere, type Camera, type Intersection, type Object3D, type Raycaster } from 'three'
import type { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import type { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import type { WebGPURenderer } from 'three/webgpu'

import { SettledSelectionPlugin } from '../tiles/SettledSelectionPlugin.js'
import { TilesFadePlugin } from '../tiles/TilesFadePlugin.js'
import type { ViewMorph } from '../view/ViewMorph.js'
import type { Atmosphere } from './Atmosphere.js'
import { normalizeAttributions, type AttributionInput, type AttributionProvider } from './attribution.js'
import type { GeographicBounds } from './camera.js'
import type { ElevatedTuple, GeographicTuple } from './geographicTuple.js'
import { wrapLongitudeDegrees } from './projection.js'
import { createTilesetCache, type TilesetCache } from './tileset/tilesetCache.js'
import { TilesetMaterialsPlugin, type TilesetMaterialCallback } from './tileset/TilesetMaterialsPlugin.js'
import { engineDataOf, measureRegion, TilesetPlacement } from './tileset/TilesetPlacement.js'
import { isGeoreferenced, tilesetMatrix } from './tileset/tilesetPlacementMatrix.js'
import { TilesetRenderer, WHOLE_EARTH_RADIUS_METERS } from './tileset/TilesetRenderer.js'
import { TilesetDrawState } from './tileset/tilesetState.js'
import { tilesetIllumination } from './tileset/tilesetIllumination.js'
import { explainLoadError } from './tileset/explainLoadError.js'
import { createSplatWorker, SplatDecoder } from './tileset/SplatDecoder.js'
import { splatLoaderExtensions } from './tileset/SplatLoaderExtension.js'

const MEGABYTE_BYTES = 2 ** 20
/** 3DTilesRenderer's `rootLoadingState` values (its `UNLOADED` and `LOADING` constants). */
const ROOT_UNLOADED = 0
const ROOT_LOADING = 2

/** A tile or the tileset's root that did not load. */
export interface TilesetLoadError {
  error: Error
  /** What failed to load. */
  url: string
}

/**
 * How a `Tileset` is loaded, placed and drawn.
 */
export interface TilesetOptions {
  /** The `tileset.json` to load. Leave it out when a plugin of `createPlugins` gives it (Cesium ion). */
  url?: string
  /**
   * 3DTilesRenderer plugins for this tileset, made once: authentication (`CesiumIonAuthPlugin`,
   * `GoogleCloudAuthPlugin`), or your own.
   */
  createPlugins?: () => readonly object[]
  /** Options of every `fetch`: headers, credentials. */
  fetchOptions?: RequestInit
  /** Screen-space error in pixels a tile may show before its finer tiles load: lower is sharper. Default: 16. */
  errorTargetPixels?: number
  /** GPU memory for the tileset's geometry, textures and splats, in bytes, apart from the terrain's. Default: 300 MB. */
  memoryBudgetBytes?: number
  /** Cross-fade tiles as they swap level of detail. Splats swap at once. Default: true. */
  fade?: boolean
  /** Decodes Draco-compressed tiles. Yours to configure and dispose; shared by any number of tilesets. */
  dracoLoader?: DRACOLoader
  /** Decodes KTX2 textures (call its `detectSupport` first). Yours to dispose. */
  ktx2Loader?: KTX2Loader
  /** Decodes Meshopt-compressed tiles: `MeshoptDecoder` of `three/addons/libs/meshopt_decoder.module.js`. */
  meshoptDecoder?: unknown
  /** Starts the worker that decodes Gaussian splats; null decodes on the main thread. Default: `createSplatWorker`. */
  createSplatWorker?: (() => Worker) | null
  /**
   * Where the tileset stands. One in coordinates of its own (a splat or photogrammetry capture; x east, y north, z up)
   * needs it: its origin goes there. One already on the Earth is moved so the middle of its foot stands there.
   */
  position?: GeographicTuple | null
  /** Turns the tileset clockwise from north, in degrees. Default: 0. */
  headingDegrees?: number
  /** Raises the tileset, for data whose heights are above sea level and not the ellipsoid. Default: 0. */
  heightOffsetMeters?: number
  /** Changes or replaces each tile's material as it loads. */
  material?: TilesetMaterialCallback
  /** Size of the points of a point cloud, in CSS pixels. Default: 3. */
  pointSizePixels?: number
  /**
   * Whether it counts as ground: the camera stays above it, and the pointer, `earth.unproject`, drawing, measuring and
   * anchors at `'terrain'` height meet it as they meet the terrain. Default: true.
   */
  ground?: boolean
  /** Credits, shown with those the tileset's plugins report. */
  attribution?: AttributionInput
  /** Called when the tileset's root has loaded, so its place and `getBounds()` are known. */
  onLoad?: (tileset: Tileset) => void
  /** Called for each tile that fails to load, instead of the console's error. */
  onError?: (error: TilesetLoadError) => void
}

/** What a tileset reads each frame. `Earth.update` passes it. */
export interface TilesetFrame {
  camera: Camera
  renderer: WebGPURenderer
  atmosphere: Atmosphere | null
}

interface TilesEvents {
  addEventListener(type: string, listener: (event: never) => void): void
  removeEventListener(type: string, listener: (event: never) => void): void
}

const IDENTITY = new Matrix4()
const sphere = new Sphere()
const hits: Intersection[] = []

/**
 * A 3D Tiles layer: photogrammetry, buildings, point clouds or Gaussian splats, in any format 3D Tiles 1.0 and 1.1 hold.
 * Tiles are lit and hazed by the atmosphere, follow the globe to the flat map, and count as ground.
 *
 * @example
 * ```ts
 * import { Tileset, type Earth } from '@earthkit/globe'
 *
 * declare const earth: Earth
 *
 * const tileset = new Tileset({
 *   url: 'https://example.com/city/tileset.json',
 *   onLoad: tileset => void earth.camera.fitBounds(tileset.getBounds()!),
 * })
 * earth.addTileset(tileset)
 * ```
 */
export class Tileset implements AttributionProvider {
  /** The tiles renderer underneath (3DTilesRenderer's `TilesRenderer`), for what this class leaves out. */
  readonly tiles: TilesetRenderer
  /** Whether it counts as ground (`TilesetOptions.ground`). */
  ground = true
  onLoad: ((tileset: Tileset) => void) | null = null
  onError: ((error: TilesetLoadError) => void) | null = null
  /** Called for each material as a tile loads (`TilesetOptions.material`). Tiles already loaded keep theirs. */
  material: TilesetMaterialCallback | null = null
  protected view: ViewMorph | null = null
  protected camera: Camera | null = null
  protected readonly placement = new TilesetPlacement()
  protected readonly drawState = new TilesetDrawState()
  protected readonly materials: TilesetMaterialsPlugin
  protected readonly splatDecoder: SplatDecoder
  protected readonly cache: TilesetCache
  protected positionValue: GeographicTuple | null = null
  protected headingDegreesValue = 0
  protected heightOffsetMetersValue = 0
  protected attributionValue: AttributionInput
  protected attributions: readonly string[] = []
  protected attributionsStale = true
  protected readonly attributionListeners = new Set<() => void>()
  /** Set when the tiles ask for another `update` (a tile finished loading), cleared by `update`. */
  protected updateRequested = false
  protected groundVersionValue = 0
  protected readonly shownErrors = new Set<string>()
  protected disposed = false

  constructor(options: TilesetOptions) {
    const { url, createPlugins } = options

    if (url === undefined && createPlugins === undefined) {
      throw new Error('Tileset: needs a url (a tileset.json), or createPlugins with one that knows it, such as CesiumIonAuthPlugin.')
    }

    this.splatDecoder = new SplatDecoder(options.createSplatWorker === undefined ? createSplatWorker : options.createSplatWorker)
    this.tiles = new TilesetRenderer(this.placement, url)
    this.tiles.group.matrixAutoUpdate = false
    // Its own cache: the default one is shared by every tiles renderer, and so its budget with the terrain's.
    this.cache = createTilesetCache()
    this.materials = new TilesetMaterialsPlugin(this.placement, this.drawState, () => this.material)
    this.applySettings(options)
    this.registerPlugins(options)
    this.listen()
  }

  protected applySettings({
    errorTargetPixels = 16,
    memoryBudgetBytes = 300 * MEGABYTE_BYTES,
    pointSizePixels = 3,
    ground = true,
    position = null,
    headingDegrees = 0,
    heightOffsetMeters = 0,
    attribution,
    material,
    onLoad,
    onError,
  }: TilesetOptions): void {
    this.errorTargetPixels = errorTargetPixels
    this.memoryBudgetBytes = memoryBudgetBytes
    this.pointSizePixels = pointSizePixels
    this.ground = ground
    this.positionValue = position
    this.headingDegreesValue = headingDegrees
    this.heightOffsetMetersValue = heightOffsetMeters
    this.attributionValue = attribution
    this.material = material ?? null
    this.onLoad = onLoad ?? null
    this.onError = onError ?? null
  }

  protected registerPlugins({ createPlugins, fetchOptions, fade = true, dracoLoader, ktx2Loader, meshoptDecoder }: TilesetOptions): void {
    const { tiles } = this

    if (fetchOptions !== undefined) tiles.fetchOptions = fetchOptions

    for (const plugin of createPlugins?.() ?? []) tiles.registerPlugin(plugin)

    tiles.registerPlugin(
      new GLTFExtensionsPlugin({
        metadata: true,
        rtc: true,
        dracoLoader: dracoLoader ?? null,
        ktxLoader: ktx2Loader ?? null,
        meshoptDecoder: meshoptDecoder ?? null,
        plugins: splatLoaderExtensions(this.splatDecoder),
      } as never),
    )
    tiles.registerPlugin(this.materials)
    if (fade) tiles.registerPlugin(new TilesFadePlugin())

    tiles.registerPlugin(new SettledSelectionPlugin())
  }

  protected get events(): TilesEvents {
    return this.tiles as unknown as TilesEvents
  }

  protected listen(): void {
    const { events } = this

    // Registered after the plugins' own listeners, and only here: the renderer goes with this tileset.
    events.addEventListener('load-root-tileset', () => this.onRootLoaded())
    events.addEventListener('needs-update', () => {
      this.updateRequested = true
    })
    events.addEventListener('tile-visibility-change', () => {
      this.placement.dirty = true
      this.attributionsStale = true
      this.groundVersionValue++
    })
    events.addEventListener('load-error', ({ error, url }: { error: Error; url: URL | string }) => {
      this.updateRequested = true
      this.reportError({ error, url: String(url) })
    })
  }

  /** The object `Earth.addTileset` adds to the scene. Set its `visible` to hide the tileset, which then loads nothing. */
  get object(): Object3D {
    return this.tiles.group
  }

  get visible(): boolean {
    return this.object.visible
  }

  set visible(value: boolean) {
    if (value === this.object.visible) return

    this.object.visible = value
    this.groundVersionValue++
    this.requestFrame()
  }

  /** Screen-space error target in pixels (`TilesetOptions.errorTargetPixels`). Applies without a reload. */
  get errorTargetPixels(): number {
    return this.tiles.errorTarget
  }

  set errorTargetPixels(value: number) {
    this.tiles.errorTarget = value
    this.requestFrame()
  }

  /** GPU memory budget in bytes (`TilesetOptions.memoryBudgetBytes`). */
  get memoryBudgetBytes(): number {
    return this.cache.maxBytesSize
  }

  set memoryBudgetBytes(value: number) {
    this.cache.maxBytesSize = value
    this.cache.minBytesSize = value * 0.75
    this.tiles.lruCache = this.cache as never
  }

  /** Size of a point cloud's points, in CSS pixels. */
  get pointSizePixels(): number {
    return this.drawState.pointSizePixels
  }

  set pointSizePixels(value: number) {
    this.drawState.pointSizePixels = value
    this.requestFrame()
  }

  /** Where it stands (`TilesetOptions.position`). Set it to move the tileset, without a reload. */
  get position(): GeographicTuple | null {
    return this.positionValue
  }

  set position(value: GeographicTuple | null) {
    this.positionValue = value
    this.place()
  }

  /** Clockwise from north, in degrees. */
  get headingDegrees(): number {
    return this.headingDegreesValue
  }

  set headingDegrees(value: number) {
    this.headingDegreesValue = value
    this.place()
  }

  get heightOffsetMeters(): number {
    return this.heightOffsetMetersValue
  }

  set heightOffsetMeters(value: number) {
    this.heightOffsetMetersValue = value
    this.place()
  }

  /** The credits: `attribution`, then what its plugins report for the tiles on screen. */
  getAttributions(): readonly string[] {
    this.refreshAttributions()

    return this.attributions
  }

  /** Calls `listener` when `getAttributions()` changes. Returns a function that removes it. */
  addAttributionListener(listener: () => void): () => void {
    this.attributionListeners.add(listener)

    return () => void this.attributionListeners.delete(listener)
  }

  /** Its own credits (`TilesetOptions.attribution`), without its plugins'. */
  get attribution(): AttributionInput {
    return this.attributionValue
  }

  set attribution(value: AttributionInput) {
    this.attributionValue = value
    this.attributionsStale = true
    if (this.refreshAttributions()) for (const listener of this.attributionListeners) listener()
  }

  /** Reads the credits again when tiles changed. True when they differ. */
  protected refreshAttributions(): boolean {
    if (!this.attributionsStale) return false

    this.attributionsStale = false
    const reported = (this.tiles as unknown as { getAttributions(target: unknown[]): { type: string; value: unknown }[] }).getAttributions([])
    const texts = reported.filter(({ type, value }) => type !== 'image' && typeof value === 'string').map(({ value }) => value as string)
    const next = normalizeAttributions([this.attributionValue, texts])

    if (next.length === this.attributions.length && next.every((text, index) => text === this.attributions[index])) return false

    this.attributions = next

    return true
  }

  /** True once the root has loaded: its bounds are known. */
  get ready(): boolean {
    return this.tiles.root !== null && this.tiles.root !== undefined
  }

  /** The box around the whole tileset, for `earth.camera.fitBounds`. Null before `onLoad`, or in no place on Earth. */
  getBounds(): GeographicBounds | null {
    const region = this.region()

    if (region === null) return null

    const [west, south, east, north] = region as [number, number, number, number, number, number]

    return {
      westDegrees: wrapLongitudeDegrees(MathUtils.radToDeg(west)),
      southDegrees: MathUtils.radToDeg(south),
      eastDegrees: wrapLongitudeDegrees(MathUtils.radToDeg(east)),
      northDegrees: MathUtils.radToDeg(north),
    }
  }

  /** The middle of the tileset on the ground, at its lowest height: a `center` for the camera. Null as `getBounds`. */
  getCenter(): ElevatedTuple | null {
    const region = this.region()

    if (region === null) return null

    const [west, south, east, north, bottom] = region as [number, number, number, number, number, number]

    return [wrapLongitudeDegrees(MathUtils.radToDeg((west + east) / 2)), MathUtils.radToDeg((south + north) / 2), bottom]
  }

  /** `[west, south, east, north, bottom, top]` of the root (radians, metres), or null while it has no place. */
  region(): readonly number[] | null {
    if (!this.ready || !this.tiles.getBoundingSphere(sphere)) return null

    if (this.positionValue === null && sphere.radius < WHOLE_EARTH_RADIUS_METERS && !isGeoreferenced(sphere.center)) return null

    return this.placement.regionOf(this.tiles.root as Tile)
  }

  /** Whether its bounds hold so much of the Earth that no region measures them (Google's photorealistic tiles). */
  get spansTheEarth(): boolean {
    return this.ready && this.tiles.getBoundingSphere(sphere) && sphere.radius > WHOLE_EARTH_RADIUS_METERS
  }

  /** Follows a globe-to-map morph. `Earth.addTileset` calls it. */
  setView(view: ViewMorph | null): void {
    this.view = view
    this.tiles.view = view
    this.placement.dirty = true
  }

  /** Goes up whenever tiles are shown, hidden or moved: heights and raycasts read before may have changed. */
  get groundVersion(): number {
    return this.groundVersionValue + this.tiles.activeTilesVersion
  }

  /**
   * The nearest point of the loaded tiles a ray meets, or null. On the globe and on the flat map, where the tiles are
   * drawn. `earth.pickTileset` answers for a point of the screen, with the feature there.
   */
  raycast(raycaster: Raycaster): Intersection | null {
    if (!this.visible || this.object.parent === null || !this.ready) return null

    const tiles = this.tiles as unknown as { accelerateRaycast: boolean }

    // The bounds the fast way walks stand on the globe; on the flat map every shown tile is tested by its own sphere.
    tiles.accelerateRaycast = (this.view?.morph ?? 0) === 0
    hits.length = 0
    raycaster.intersectObject(this.object, true, hits)
    let closest: Intersection | null = null

    for (const hit of hits) if (closest === null || hit.distance < closest.distance) closest = hit

    hits.length = 0

    return closest
  }

  /** True while its root or tiles are loading, or a loaded tile waits for the next `update`. */
  get loading(): boolean {
    if (!this.visible) return false

    const { stats, rootLoadingState, isLoading } = this.tiles as unknown as {
      stats: { queued: number; downloading: number; parsing: number }
      rootLoadingState: number
      isLoading: boolean
    }

    return (
      rootLoadingState === ROOT_UNLOADED ||
      rootLoadingState === ROOT_LOADING ||
      isLoading ||
      this.updateRequested ||
      stats.queued + stats.downloading + stats.parsing > 0
    )
  }

  /** True while tiles are shown but none has been drawn yet: their first shader compiles in the background. */
  get waitingForFirstCompile(): boolean {
    return this.visible && this.materials.waiting(this.tiles.visibleTiles as Iterable<Tile>)
  }

  /** Calls `listener` whenever the tileset needs another frame. `Earth.addTileset` does. Returns a function that removes it. */
  addFrameRequestListener(listener: () => void): () => void {
    for (const type of ['needs-update', 'needs-render', 'load-error']) this.events.addEventListener(type, listener)

    return () => {
      for (const type of ['needs-update', 'needs-render', 'load-error']) this.events.removeEventListener(type, listener)
    }
  }

  protected requestFrame(): void {
    ;(this.tiles as unknown as { dispatchEvent(event: { type: string }): void }).dispatchEvent({ type: 'needs-render' })
  }

  /**
   * Selects and loads tiles for this camera and places them for the view. Call once per frame, before rendering:
   * `Earth.update` does.
   */
  update({ camera, renderer, atmosphere }: TilesetFrame): void {
    this.updateRequested = false
    if (this.disposed || !this.visible) return

    this.followCamera(camera, renderer)
    this.tiles.update()
    if (this.placement.apply(this.tiles.visibleTiles as Set<Tile>, this.tiles.activeTiles as Set<Tile>, this.view)) this.groundVersionValue++

    this.updateDrawState(atmosphere)
    if (this.attributionsStale && this.refreshAttributions()) for (const listener of this.attributionListeners) listener()
  }

  protected followCamera(camera: Camera, renderer: WebGPURenderer): void {
    if (this.camera !== null && this.camera !== camera) this.tiles.deleteCamera(this.camera)

    this.camera = camera
    this.tiles.setCamera(camera)
    this.tiles.setResolutionFromRenderer(camera, renderer as never)
  }

  protected updateDrawState(atmosphere: Atmosphere | null): void {
    const { drawState, view } = this

    drawState.hasAtmosphere = atmosphere !== null
    drawState.flatMapLuminance = view?.flatMapLuminance ?? 1
    // The map's lamp: from the north-west, high, as hill shading is drawn.
    if (view !== null) drawState.flatLightDirection.set(-0.4, 0.4, 0.82).transformDirection(view.anchorFrame)

    if (this.tiles.getBoundingSphere(sphere)) tilesetIllumination(atmosphere, sphere.center.applyMatrix4(this.placement.matrix), drawState.illumination)
  }

  protected onRootLoaded(): void {
    if (this.region() === null) {
      console.warn(
        'Tileset: this tileset is in coordinates of its own, not on the Earth, so it is drawn nowhere. ' +
          'Give it a position: [longitudeDegrees, latitudeDegrees, heightMeters], where its origin goes.',
      )
    }

    this.place()
    this.onLoad?.(this)
  }

  /** Puts the tiles where `position`, `headingDegrees` and `heightOffsetMeters` say, once the root tells where they were. */
  protected place(): void {
    if (!this.ready || !this.tiles.getBoundingSphere(sphere)) return

    const { group } = this.tiles

    this.placement.setMatrix(
      tilesetMatrix(sphere.center, measureRegion(engineDataOf(this.tiles.root as Tile).boundingVolume, IDENTITY)[4]!, {
        position: this.positionValue,
        headingDegrees: this.headingDegreesValue,
        heightOffsetMeters: this.heightOffsetMetersValue,
      }),
    )
    group.matrix.copy(this.placement.matrix)
    group.matrixWorldNeedsUpdate = true
    group.updateWorldMatrix(true, false)
    this.groundVersionValue++
    this.requestFrame()
  }

  protected reportError(failure: TilesetLoadError): void {
    if (failure.error.name === 'AbortError') return

    if (this.onError !== null) {
      this.onError(failure)

      return
    }

    // Thousands of tiles may fail for one reason: say it once.
    const message = explainLoadError(failure.error)

    if (this.shownErrors.has(message)) return

    this.shownErrors.add(message)
    console.error(`Tileset: ${failure.url} did not load. ${message}`)
  }

  /** Frees the tiles for good. Loaders passed in stay yours. Safe to call again. */
  dispose(): void {
    if (this.disposed) return

    this.disposed = true
    this.splatDecoder.dispose()
    this.attributionListeners.clear()
    this.tiles.dispose()
  }
}
