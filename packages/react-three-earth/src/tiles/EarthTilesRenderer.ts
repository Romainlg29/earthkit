import { TilesRenderer, type Tile } from '3d-tiles-renderer'
import { Box3, Frustum, Matrix4, Vector3 } from 'three'

import { UsedTiles, type TileCache } from './UsedTiles.js'
import type { ViewMorph } from '../view/ViewMorph.js'
import { latitudeToMercatorY, longitudeToMercatorX, mercatorScaleFactor, WEB_MERCATOR_HALF_EXTENT_METERS, wrapMercatorXNear } from '../view/webMercator.js'

/** What `calculateTileViewError` writes (3DTilesRenderer's view error target). */
export interface TileViewError {
  inView: boolean
  error: number
  distanceFromCamera: number
}

/** 3DTilesRenderer's per-camera data, computed in `prepareForTraversal` (private there). */
interface CameraInfo {
  frustum: Frustum
  position: Vector3
  isOrthographic: boolean
  sseDenominator: number
  pixelSize: number
}

/** A camera seen from the map's anchor frame (flat metres around the anchor, east-north-up axes). */
interface FlatCameraInfo {
  frustum: Frustum
  position: Vector3
}

/** The stock renderer, with the internals this class overrides (untyped upstream, pinned to 0.5.x). */
const TilesRendererWithInternals = TilesRenderer as unknown as new (url?: string) => TilesRenderer & {
  cameraInfo: CameraInfo[]
  prepareForTraversal(): void
  calculateTileViewError(tile: Tile, target: TileViewError): void
  preprocessNode(tile: Tile, tilesetDirectory: string, parentTile?: Tile | null): void
  parseTile(buffer: ArrayBuffer, tile: Tile, extension: string, url: string, abortSignal: AbortSignal): Promise<void>
  traverse(before: ((tile: Tile) => boolean | void) | null, after: ((tile: Tile) => void) | null, ensureFullyProcessed?: boolean): void
  setTileActive(tile: Tile, active: boolean): void
  ensureChildrenArePreprocessed(tile: Tile, forceImmediate?: boolean): void
  calculateTileViewErrorWithPlugin(tile: Tile, target: TileViewError): void
  invokeAllPlugins(visit: (plugin: TilesPlugin) => unknown): Promise<unknown[]> | null
  invokeOnePlugin(visit: (plugin: TilesPlugin) => unknown): unknown
  removeUnusedPendingTiles(): void
  plugins: TilesPlugin[]
  usedSet: Set<Tile>
  loadingTiles: Set<Tile>
  errorFalloff: number
}

/** A plugin, or the renderer itself, as `invokeAllPlugins` hands them on. */
interface TilesPlugin {
  calculateTileViewError?: (tile: Tile, target: TileViewError) => unknown
}

/** The engine data of a tile whose bounding volume is a region (3DTilesRenderer's `TileBoundingVolume`). */
interface RegionTile {
  boundingVolume?: { region?: number[] }
  engineData?: { boundingVolume?: { setRegionData(ellipsoid: unknown, ...region: number[]): void } }
  [EXAGGERATED]?: boolean
}

/** Set on tiles whose bounding volume holds exaggerated heights, so a return to 1 restores them. */
const EXAGGERATED = Symbol('EXAGGERATED')

const flatBox = new Box3()
const flatError: TileViewError = { inView: false, error: 0, distanceFromCamera: Infinity }
/** What `measureFlatBox` gathers over the cameras and world copies: scratch. */
const flatMeasure = { inView: false, inViewError: 0, inViewDistance: Infinity, maximumError: 0, minimumDistance: Infinity }
const groupToAnchor = new Matrix4()

/** 3DTilesRenderer takes any truthy value a hook returns as its answer. */
const isAnswer: (result: unknown) => boolean = Boolean

const appendTo = (list: unknown[] | null, item: unknown): unknown[] => {
  if (list === null) return [item]

  list.push(item)

  return list
}

/**
 * Bounds of a tile on the flat map, in metres around the anchor along its east-north-up axes, from its
 * region bounding volume (`[west, south, east, north, minimumHeight, maximumHeight]`, radians and metres).
 * Returns the largest Web Mercator scale factor over the tile, which scales its geometric error.
 *
 * @internal
 */
export const getFlatRegionBox = (region: readonly number[], view: ViewMorph, target: Box3, exaggeration = 1): number => {
  const [west, south, east, north, regionMinimumHeight, regionMaximumHeight] = region as [number, number, number, number, number, number]
  const minimumHeight = regionMinimumHeight * exaggeration
  const maximumHeight = regionMaximumHeight * exaggeration
  // Take the copy of the world the meshes are drawn on (see FlatMapPlugin), relative to the anchor.
  const unwrappedEast = east < west ? east + 2 * Math.PI : east
  const centerX = longitudeToMercatorX((west + unwrappedEast) / 2)
  const shift = wrapMercatorXNear(centerX, view.worldCopyReferenceXMeters) - centerX
  const anchorX = view.anchorMercatorXMeters - shift
  const anchorY = latitudeToMercatorY(view.anchorLatitudeRadians)
  const scale = view.scale
  const largestScaleFactor = Math.max(mercatorScaleFactor(south), mercatorScaleFactor(north))
  const smallestScaleFactor = south <= 0 && north >= 0 ? 1 : Math.min(mercatorScaleFactor(south), mercatorScaleFactor(north))
  const lowLargest = minimumHeight * largestScaleFactor
  const lowSmallest = minimumHeight * smallestScaleFactor
  const highLargest = maximumHeight * largestScaleFactor
  const highSmallest = maximumHeight * smallestScaleFactor

  target.min.set(
    (longitudeToMercatorX(west) - anchorX) * scale,
    (latitudeToMercatorY(south) - anchorY) * scale,
    Math.min(lowLargest, lowSmallest, highLargest, highSmallest) * scale,
  )
  target.max.set(
    (longitudeToMercatorX(unwrappedEast) - anchorX) * scale,
    (latitudeToMercatorY(north) - anchorY) * scale,
    Math.max(lowLargest, lowSmallest, highLargest, highSmallest) * scale,
  )

  return largestScaleFactor
}

/**
 * A `TilesRenderer` that also selects tiles for the flat map. On the globe it is the stock renderer. On the map, a tile's
 * visibility and screen-space error come from where its region lies on the map plane, its geometric error scaled by Web
 * Mercator's enlargement there; during the morph, a tile is loaded if either view needs it. Tiles without a region
 * (boxes, spheres) are selected as on the globe.
 *
 * With `exaggeration`, region volumes hold heights scaled like the drawn terrain, so tiles are culled, selected and
 * raycast against the ground as drawn. The tile's own `region` keeps the data's heights.
 *
 * @example
 * ```ts
 * import { EarthTilesRenderer, RasterDemTerrainPlugin } from '@earthkit/globe/tiles'
 *
 * // The terrain's own tiles renderer: plugins build the meshes, `update` selects what the camera needs.
 * const tiles = new EarthTilesRenderer('https://example.com/terrain/{z}/{x}/{y}.png')
 * tiles.registerPlugin(new RasterDemTerrainPlugin({ url: 'https://example.com/terrain/{z}/{x}/{y}.png', factors: { red: 256, green: 1, blue: 1 / 256, baseShift: 32768 } }))
 * tiles.dispose()
 * ```
 */
export class EarthTilesRenderer extends TilesRendererWithInternals {
  /** The morph to follow. Null selects tiles for the globe only. */
  view: ViewMorph | null = null
  protected readonly usedTiles = new UsedTiles()
  override usedSet = this.usedTiles as unknown as Set<Tile>
  /** The plugins and this renderer, last: what the stock renderer lists again for every hook of every tile. */
  protected hookTargets: TilesPlugin[] = []
  protected readonly flatCameraInfo: FlatCameraInfo[] = []
  protected exaggerationValue = 1
  protected activeTilesVersionValue = 0

  /**
   * Goes up whenever a tile turns active or inactive: the tiles a raycast tests (the active ones, off screen too, unlike
   * the visible ones) changed.
   */
  get activeTilesVersion(): number {
    return this.activeTilesVersionValue
  }

  override setTileActive(tile: Tile, active: boolean): void {
    super.setTileActive(tile, active)
    this.activeTilesVersionValue++
  }

  /** Without the closure the stock method makes for every tile of a selection, before it sees there is nothing to do. @hot */
  override ensureChildrenArePreprocessed(tile: Tile, forceImmediate?: boolean): void {
    const children = tile.children as Tile[] | undefined

    if (children === undefined) return

    if (children.length === 0 || (children.at(-1) as { traversal?: object }).traversal !== undefined) return

    super.ensureChildrenArePreprocessed(tile, forceImmediate)
  }

  /** Without the stock method's plugin list and closure per tile, unless a plugin takes part (`LoadRegionPlugin`). @hot */
  override calculateTileViewErrorWithPlugin(tile: Tile, target: TileViewError): void {
    if (this.errorFalloff > 0 || this.hasViewErrorPlugin()) super.calculateTileViewErrorWithPlugin(tile, target)
    else this.calculateTileViewError(tile, target)
  }

  /** @hot */
  protected hasViewErrorPlugin(): boolean {
    const { plugins } = this

    for (let index = 0; index < plugins.length; index++) if (plugins[index]!.calculateTileViewError !== undefined) return true

    return false
  }

  /** @hot */
  override invokeAllPlugins(visit: (plugin: TilesPlugin) => unknown): Promise<unknown[]> | null {
    const targets = this.followPlugins()
    let pending: unknown[] | null = null

    for (let index = 0; index < targets.length; index++) {
      const result = visit(targets[index]!)

      if (isAnswer(result)) pending = appendTo(pending, result)
    }

    return pending === null ? null : Promise.all(pending)
  }

  /** @hot */
  override invokeOnePlugin(visit: (plugin: TilesPlugin) => unknown): unknown {
    const targets = this.followPlugins()

    for (let index = 0; index < targets.length; index++) {
      const result = visit(targets[index]!)

      if (isAnswer(result)) return result
    }

    return null
  }

  /** `hookTargets`, listed again (into a new array: a hook may register plugins while one is read) when the plugins change. @hot */
  protected followPlugins(): TilesPlugin[] {
    const { plugins, hookTargets } = this
    let isCurrent = hookTargets.length === plugins.length + 1

    for (let index = 0; isCurrent && index < plugins.length; index++) isCurrent = plugins[index] === hookTargets[index]

    return isCurrent ? hookTargets : this.listHookTargets()
  }

  protected listHookTargets(): TilesPlugin[] {
    this.hookTargets = [...this.plugins, this]

    return this.hookTargets
  }

  /** The stock renderer calls it right after each selection. @hot */
  override removeUnusedPendingTiles(): void {
    this.usedTiles.release(this.lruCache as unknown as TileCache)
    if (this.loadingTiles.size > 0) super.removeUnusedPendingTiles()
  }

  /** How much terrain heights are scaled (see `Terrain.exaggeration`). Setting it refits every tile's bounding volume. */
  get exaggeration(): number {
    return this.exaggerationValue
  }

  set exaggeration(value: number) {
    if (value === this.exaggerationValue) return

    this.exaggerationValue = value
    this.traverse(tile => void this.fitExaggeratedVolume(tile), null, false)
  }

  override preprocessNode(tile: Tile, tilesetDirectory: string, parentTile: Tile | null = null): void {
    super.preprocessNode(tile, tilesetDirectory, parentTile)
    this.fitExaggeratedVolume(tile)
  }

  /** Terrain plugins refit a tile's region to its heights when it parses: scale it again after them. */
  // oxlint-disable-next-line max-params -- overrides 3DTilesRenderer's parseTile, which takes these five
  override async parseTile(buffer: ArrayBuffer, tile: Tile, extension: string, url: string, abortSignal: AbortSignal): Promise<void> {
    await super.parseTile(buffer, tile, extension, url, abortSignal)
    if (this.exaggerationValue !== 1) this.fitExaggeratedVolume(tile)
  }

  protected fitExaggeratedVolume(tile: Tile): void {
    const regionTile = tile as RegionTile
    const region = regionTile.boundingVolume?.region
    const volume = regionTile.engineData?.boundingVolume

    if (region === undefined || volume === undefined) return

    const exaggeration = this.exaggerationValue

    if (exaggeration === 1 && regionTile[EXAGGERATED] !== true) return

    const [west, south, east, north, minimumHeight, maximumHeight] = region as [number, number, number, number, number, number]

    volume.setRegionData(this.ellipsoid, west, south, east, north, minimumHeight * exaggeration, maximumHeight * exaggeration)
    regionTile[EXAGGERATED] = exaggeration !== 1
  }

  override prepareForTraversal(): void {
    super.prepareForTraversal()
    const view = this.view

    if (view === null || view.morph === 0) return

    // Upstream's frustum and camera position are in the group's frame (ECEF for terrain, placed by `Tileset.position`
    // for a tileset). It and the anchor frame are rigid, so distances measured in them are world distances.
    groupToAnchor.copy(view.anchorFrame).invert().multiply(this.group.matrixWorld)
    while (this.flatCameraInfo.length < this.cameraInfo.length) this.flatCameraInfo.push({ frustum: new Frustum(), position: new Vector3() })

    this.flatCameraInfo.length = this.cameraInfo.length
    for (let index = 0; index < this.cameraInfo.length; index++) {
      const info = this.cameraInfo[index]!
      const flat = this.flatCameraInfo[index]!

      flat.frustum.copy(info.frustum)
      const planes = flat.frustum.planes

      for (let plane = 0; plane < planes.length; plane++) planes[plane]!.applyMatrix4(groupToAnchor)

      flat.position.copy(info.position).applyMatrix4(groupToAnchor)
    }
  }

  override calculateTileViewError(tile: Tile, target: TileViewError): void {
    const view = this.view
    const morph = view?.morph ?? 0
    const region = view === null || morph === 0 ? undefined : this.flatRegionOf(tile)

    if (view === null || morph === 0 || region === undefined) {
      super.calculateTileViewError(tile, target)

      return
    }

    if (morph === 1) {
      this.calculateFlatTileViewError(tile, region, view, target)

      return
    }

    super.calculateTileViewError(tile, target)
    this.calculateFlatTileViewError(tile, region, view, flatError)
    if (target.inView && flatError.inView) {
      target.error = Math.max(target.error, flatError.error)
      target.distanceFromCamera = Math.min(target.distanceFromCamera, flatError.distanceFromCamera)
    } else if (flatError.inView) {
      target.inView = true
      target.error = flatError.error
      target.distanceFromCamera = flatError.distanceFromCamera
    }
  }

  /** The region a tile covers on the flat map (as `getFlatRegionBox` takes it); undefined selects the tile as on the globe. */
  protected flatRegionOf(tile: Tile): readonly number[] | undefined {
    return (tile.boundingVolume as { region?: number[] } | undefined)?.region
  }

  /**
   * A tile's view error on the flat map: over every copy of the world on screen (the tile is drawn once per copy, see
   * FlatMapPlugin) and every camera.
   *
   * @hot
   */
  protected calculateFlatTileViewError(tile: Tile, region: readonly number[], view: ViewMorph, target: TileViewError): void {
    const scaleFactor = getFlatRegionBox(region, view, flatBox, this.exaggerationValue)
    const geometricError = tile.geometricError * view.scale * scaleFactor
    const worldWidthMeters = 2 * WEB_MERCATOR_HALF_EXTENT_METERS * view.scale
    const baseMinimumX = flatBox.min.x
    const baseMaximumX = flatBox.max.x

    flatMeasure.inView = false
    flatMeasure.inViewError = 0
    flatMeasure.inViewDistance = Infinity
    flatMeasure.maximumError = 0
    flatMeasure.minimumDistance = Infinity
    for (let copy = view.firstWorldCopy; copy < view.firstWorldCopy + view.worldCopyCount; copy++) {
      flatBox.min.x = baseMinimumX + copy * worldWidthMeters
      flatBox.max.x = baseMaximumX + copy * worldWidthMeters
      this.measureFlatBox(geometricError)
    }

    const { inView } = flatMeasure

    target.inView = inView
    target.error = inView ? flatMeasure.inViewError : flatMeasure.maximumError
    target.distanceFromCamera = inView ? flatMeasure.inViewDistance : flatMeasure.minimumDistance
  }

  /**
   * Measures one world copy of the tile (`flatBox`) from every camera: the largest errors and the smallest distances,
   * in view and overall, kept in `flatMeasure` across the copies.
   *
   * @hot
   */
  protected measureFlatBox(geometricError: number): void {
    for (let index = 0; index < this.cameraInfo.length; index++) {
      const info = this.cameraInfo[index]!
      const flat = this.flatCameraInfo[index]

      if (flat === undefined) continue

      let error: number
      let distance: number

      if (info.isOrthographic) {
        error = geometricError / info.pixelSize
        distance = Infinity
      } else {
        distance = flatBox.distanceToPoint(flat.position)
        error = distance === 0 ? Infinity : geometricError / (distance * info.sseDenominator)
      }

      if (flat.frustum.intersectsBox(flatBox)) {
        flatMeasure.inView = true
        flatMeasure.inViewError = Math.max(flatMeasure.inViewError, error)
        flatMeasure.inViewDistance = Math.min(flatMeasure.inViewDistance, distance)
      }

      flatMeasure.maximumError = Math.max(flatMeasure.maximumError, error)
      flatMeasure.minimumDistance = Math.min(flatMeasure.minimumDistance, distance)
    }
  }
}
