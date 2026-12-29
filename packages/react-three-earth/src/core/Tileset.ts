import type { Tile } from '3d-tiles-renderer'
import { ImplicitTilingPlugin } from '3d-tiles-renderer/core/plugins'
import { GLTFExtensionsPlugin } from '3d-tiles-renderer/three/plugins'
import { MathUtils, Matrix4, Sphere, Vector3, type Camera, type Intersection, type Object3D, type Raycaster } from 'three'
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
import { TilesetRays } from './tileset/TilesetRays.js'
import { TilesetDrawState } from './tileset/tilesetState.js'
import type { TilesetLoadError, TilesetOptions } from './tileset/TilesetOptions.js'
import { tilesetIllumination } from './tileset/tilesetIllumination.js'
import { explainLoadError } from './tileset/explainLoadError.js'
import { createSplatWorker, SplatDecoder } from './tileset/SplatDecoder.js'
import { splatLoaderExtensions } from './tileset/SplatLoaderExtension.js'

const MEGABYTE_BYTES = 2 ** 20
/** 3DTilesRenderer's `rootLoadingState` values (its `UNLOADED` and `LOADING` constants). */
const ROOT_UNLOADED = 0
const ROOT_LOADING = 2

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
const litPoint = new Vector3()

/**
 * A 3D Tiles layer: photogrammetry, buildings, point clouds or Gaussian splats, in the formats of 3D Tiles 1.0 and 1.1.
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
 *   onLoad: tileset => {
 *     const bounds = tileset.getBounds()
 *     if (bounds !== null) void earth.camera.fitBounds(bounds)
 *   },
 * })
 * earth.addTileset(tileset)
 * ```
 */
export class Tileset implements AttributionProvider {
  /** The tiles renderer underneath (3DTilesRenderer's `TilesRenderer`), for what this class leaves out. */
  readonly tiles: TilesetRenderer
  onLoad: ((tileset: Tileset) => void) | null = null
  onError: ((error: TilesetLoadError) => void) | null = null
  /** Called for each material as a tile loads (`TilesetOptions.material`). Tiles already loaded keep theirs. */
  material: TilesetMaterialCallback | null = null
  protected view: ViewMorph | null = null
  protected camera: Camera | null = null
  protected readonly placement = new TilesetPlacement()
  protected readonly rays = new TilesetRays(this, this.placement)
  protected readonly drawState = new TilesetDrawState()
  protected readonly materials: TilesetMaterialsPlugin
  protected readonly splatDecoder: SplatDecoder
  protected readonly cache: TilesetCache
  protected groundValue = true
  protected errorTargetPixelsValue = 16
  protected activeTilesVersion = -1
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

    tiles.registerPlugin(this.rays)
    for (const plugin of createPlugins?.() ?? []) tiles.registerPlugin(plugin)

    tiles.registerPlugin(
      new GLTFExtensionsPlugin({
        metadata: true,
        rtc: true,
        // The loaders are the app's.
        autoDispose: false,
        dracoLoader: dracoLoader ?? null,
        ktxLoader: ktx2Loader ?? null,
        meshoptDecoder: meshoptDecoder ?? null,
        plugins: splatLoaderExtensions(this.splatDecoder),
      } as never),
    )
    tiles.registerPlugin(new ImplicitTilingPlugin())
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

  /** The object `Earth.addTileset` adds to the scene. Use `tileset.visible` to hide it. */
  get object(): Object3D {
    return this.tiles.group
  }

  /** Set to false to hide the tileset, stop loading tiles and invalidate cached ground heights. */
  get visible(): boolean {
    return this.object.visible
  }

  set visible(value: boolean) {
    if (value === this.object.visible) return

    this.object.visible = value
    this.groundVersionValue++
    this.requestFrame()
  }

  /** Whether it counts as ground (`TilesetOptions.ground`). */
  get ground(): boolean {
    return this.groundValue
  }

  set ground(value: boolean) {
    if (this.groundValue === value) return

    this.groundValue = value
    this.groundVersionValue++
    this.requestFrame()
  }

  /** Screen-space error target in pixels (`TilesetOptions.errorTargetPixels`). Applies without a reload. */
  get errorTargetPixels(): number {
    return this.errorTargetPixelsValue
  }

  set errorTargetPixels(value: number) {
    this.errorTargetPixelsValue = value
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

  /**
   * The box around the whole tileset, for `earth.camera.fitBounds`. Null before `onLoad`, for a tileset in no place on
   * the Earth, and for one of the whole Earth.
   */
  getBounds(): GeographicBounds | null {
    const region = this.region()

    if (region === null || this.spansTheEarth) return null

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

    if (region === null || this.spansTheEarth) return null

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

  /** Goes up when tiles are shown, hidden or moved. Moving the parent of `object` leaves this value unchanged. */
  get groundVersion(): number {
    return this.groundVersionValue + this.tiles.activeTilesVersion
  }

  /**
   * Height of the highest active surface, including roofs, in metres above the WGS84 ellipsoid at a position in radians.
   * Works with `ground` off. Add `object` to a scene first. Returns null where no tile answers or while the view morphs.
   * The last position costs no new ray until `groundVersion` changes or the parent moves. Read again after either.
   *
   * @hot
   * @example
   * ```ts
   * import type { Tileset } from '@earthkit/globe'
   *
   * declare const tileset: Tileset
   *
   * const heightMeters = tileset.sampleElevation(-Math.PI / 2, 0)
   * ```
   */
  sampleElevation(longitudeRadians: number, latitudeRadians: number): number | null {
    return this.rays.sampleElevation(this.view, longitudeRadians, latitudeRadians)
  }

  /**
   * Geometric error in metres of the tile that supplied the height at a position in radians. Returns null when
   * `sampleElevation` misses or the error is unknown. The largest axis scale of the combined tile transforms counts.
   * Zero means the tile is the finest its author made. The height can still be inaccurate.
   * Both readings share the last ray in either order until `groundVersion` changes or the parent moves.
   *
   * @hot
   * @example
   * ```ts
   * import type { Tileset } from '@earthkit/globe'
   *
   * declare const tileset: Tileset
   *
   * const heightMeters = tileset.sampleElevation(-Math.PI / 2, 0)
   * const errorMeters = tileset.sampleElevationErrorMeters(-Math.PI / 2, 0)
   * ```
   */
  sampleElevationErrorMeters(longitudeRadians: number, latitudeRadians: number): number | null {
    return this.rays.sampleElevationErrorMeters(this.view, longitudeRadians, latitudeRadians)
  }

  /**
   * The nearest point of the loaded tiles a ray meets, or null. On the globe and on the flat map, where the tiles are
   * drawn. `earth.pickTileset` answers for a point of the screen, with the feature there.
   */
  raycast(raycaster: Raycaster): Intersection | null {
    return this.rays.raycast(raycaster, this.view?.morph ?? 0)
  }

  /** True while its root or tiles are loading, or a loaded tile waits for the next `update`. */
  get loading(): boolean {
    if (!this.visible || this.disposed) return false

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
    return this.visible && !this.disposed && this.materials.waiting(this.tiles.visibleTiles as Iterable<Tile>)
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

    this.rays.followParent()
    this.followCamera(camera, renderer)
    // Every frame: a sign-in plugin may set its own once it knows the asset.
    this.tiles.errorTarget = this.errorTargetPixelsValue
    this.tiles.update()
    if (this.tiles.activeTilesVersion !== this.activeTilesVersion) {
      this.activeTilesVersion = this.tiles.activeTilesVersion
      this.placement.dirty = true
    }

    if (this.placement.apply(this.tiles.visibleTiles as Set<Tile>, this.tiles.activeTiles as Set<Tile>, this.view)) this.groundVersionValue++

    this.updateDrawState(atmosphere, camera)
    if (this.attributionsStale && this.refreshAttributions()) for (const listener of this.attributionListeners) listener()
  }

  protected followCamera(camera: Camera, renderer: WebGPURenderer): void {
    if (this.camera !== null && this.camera !== camera) this.tiles.deleteCamera(this.camera)

    this.camera = camera
    this.tiles.setCamera(camera)
    this.tiles.setResolutionFromRenderer(camera, renderer as never)
  }

  protected updateDrawState(atmosphere: Atmosphere | null, camera: Camera): void {
    const { drawState, view } = this

    drawState.hasAtmosphere = atmosphere !== null
    drawState.flatMapLuminance = view?.flatMapLuminance ?? 1
    // The map's lamp: from the north-west, high, as hill shading is drawn.
    if (view !== null) drawState.flatLightDirection.set(-0.4, 0.4, 0.82).transformDirection(view.anchorFrame)

    if (!this.tiles.getBoundingSphere(sphere)) return

    // A tileset of the whole Earth is lit as it is where the camera is.
    if (this.spansTheEarth) litPoint.setFromMatrixPosition(camera.matrixWorld)
    else litPoint.copy(sphere.center).applyMatrix4(this.placement.matrix)

    tilesetIllumination(atmosphere, litPoint, drawState.illumination)
  }

  protected onRootLoaded(): void {
    // A sign-in that failed ends here too, without a root: `load-error` told of it.
    if (this.disposed || !this.ready) return

    if (this.region() === null) {
      console.warn(
        'Tileset: this tileset is in coordinates of its own, not on the Earth, so it is drawn nowhere. ' +
          'Give it a position: [longitudeDegrees, latitudeDegrees, heightMeters], where its origin goes.',
      )
    }

    this.place()
    // Apart: 3DTilesRenderer drops the root when a listener throws.
    queueMicrotask(() => {
      if (!this.disposed) this.onLoad?.(this)
    })
  }

  /** Puts the tiles where `position`, `headingDegrees` and `heightOffsetMeters` say, once the root tells where they were. */
  protected place(): void {
    if (!this.ready || !this.tiles.getBoundingSphere(sphere)) return

    const { group } = this.tiles

    this.placement.setMatrix(this.spansTheEarth ? this.unmovedMatrix() : this.placedMatrix(sphere.center))
    group.matrix.copy(this.placement.matrix)
    group.matrixWorldNeedsUpdate = true
    group.updateWorldMatrix(true, false)
    this.groundVersionValue++
    this.requestFrame()
  }

  protected placedMatrix(center: Vector3): Matrix4 {
    return tilesetMatrix(center, measureRegion(engineDataOf(this.tiles.root as Tile).boundingVolume, IDENTITY)[4]!, {
      position: this.positionValue,
      headingDegrees: this.headingDegreesValue,
      heightOffsetMeters: this.heightOffsetMetersValue,
    })
  }

  /** A tileset of the whole Earth stays where it is: moving it whole would raise one side and sink the other. */
  protected unmovedMatrix(): Matrix4 {
    if (this.positionValue !== null || this.headingDegreesValue !== 0 || this.heightOffsetMetersValue !== 0) {
      console.warn(
        'Tileset: position, headingDegrees and heightOffsetMeters do nothing for a tileset of the whole Earth. ' +
          'Leave them out, and leave out <Terrain> if it pokes through the tiles.',
      )
    }

    return IDENTITY
  }

  protected reportError(failure: TilesetLoadError): void {
    if (this.disposed || failure.error.name === 'AbortError') return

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
