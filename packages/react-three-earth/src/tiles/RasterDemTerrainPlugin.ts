import type { Tile } from '3d-tiles-renderer'
import { BufferAttribute, BufferGeometry, Mesh, MeshBasicMaterial, type Object3D } from 'three'

import type { DemUnpackFactors } from '../vector/raster/rasterTiles.js'
import { WEB_MERCATOR_MAX_LATITUDE_RADIANS } from '../view/webMercator.js'
import { DemMeshBuilder } from './dem/DemMeshBuilder.js'
import { TERRAIN_ELEVATION_ATTRIBUTE } from './terrainSurface.js'
import { demTileGeometricError, webMercatorTileBounds, type TerrainSurface } from './dem/demSurface.js'
import type { DemImageDecoder, DemTask } from './dem/demTasks.js'
import { readTileJson, type TileJsonInfo } from './imagery/XYZImageryOverlay.js'

/** Grid cells along each side of a terrain tile: as many samples as a Cesium heightmap tile (65). */
const DEM_TILE_SEGMENTS = 64
/** Rings and columns of the polar caps. */
const CAP_RINGS = 8
const CAP_SEGMENTS = 128
/** Heights a tile is assumed to span before its data loads: the deepest ocean trench (Terrarium has bathymetry) to Everest. */
const INITIAL_MINIMUM_HEIGHT_METERS = -11_000
const INITIAL_MAXIMUM_HEIGHT_METERS = 9_000
/** Encoded elevation tiles kept at the data's deepest zoom, for the tiles drawn deeper than the data. */
const RETAINED_RASTER_COUNT = 64
/** Seafloor rasters (`seafloorMaximumZoom`) kept, encoded: each serves every deeper tile under it. */
const SEAFLOOR_RASTER_COUNT = 16
/** How long a seafloor raster whose request failed is not asked for again, milliseconds. */
const SEAFLOOR_RETRY_MILLISECONDS = 30_000
/** Skirt along the edge of Web Mercator, where tiles meet the polar caps (which follow the coarse zoom 0 row). */
const POLAR_EDGE_SKIRT_LENGTH_METERS = 3000
/** The cap's skirt reaches below the Web Mercator tiles' edges, which are finer than the zoom 0 row it follows. */
const CAP_SKIRT_LENGTH_METERS = 3000
/** Statuses of a tile the server does not have (past its last zoom, outside its bounds): its parent stands in. */
const MISSING_TILE_STATUSES = new Set([204, 404])

const DEM_TILE = Symbol('DEM_TILE')
const CHILDREN_EXPANDED = Symbol('DEM_CHILDREN_EXPANDED')

/** What the plugin knows of a tile it made. */
interface DemTileInfo {
  x: number
  y: number
  z: number
  /** The tile whose raster this one reads: itself, its ancestor at the data's deepest zoom, or the nearest ancestor the server has. */
  sourceX: number
  sourceY: number
  sourceZ: number
  /** A polar cap, built from the zoom 0 raster. */
  cap: 'north' | 'south' | null
}

interface TileCoordinates {
  x: number
  y: number
  z: number
}

interface DemTile {
  refine: 'REPLACE'
  geometricError: number
  boundingVolume: { region: number[] }
  content: { uri: string } | null
  children: DemTile[]
  [DEM_TILE]?: DemTileInfo
  [CHILDREN_EXPANDED]?: true
}

/** A tile this plugin made, with what it knows of it. */
type MadeDemTile = Tile & DemTile & { [DEM_TILE]: DemTileInfo }

const isMadeDemTile = (tile: Tile & DemTile): tile is MadeDemTile => tile[DEM_TILE] !== undefined

/** The parts of `TilesRenderer` the plugin uses. */
interface TilesRendererLike {
  errorTarget: number
  rootURL: string
  fetchOptions: RequestInit
  ellipsoid: unknown
  invokeOnePlugin<Result>(callback: (plugin: { fetchData?: (url: string, options: RequestInit) => unknown }) => Result): Result
  preprocessTileset(json: object, url: string, parent?: unknown): void
}

/**
 * Options of `RasterDemTerrainPlugin`: the tiles' URL, how elevation is packed into their colours, and the terrain worker.
 */
export interface RasterDemTerrainPluginOptions {
  /** URL template with `{z}`, `{x}` and `{y}` (or `{-y}`). Pass this or `tileJsonUrl`. */
  url?: string
  /** A TileJSON document giving the template, `maxzoom`, `scheme` and `attribution`. */
  tileJsonUrl?: string
  /** The deepest zoom the server has; deeper tiles reuse its rasters. Default: the TileJSON's `maxzoom`, or 15. */
  maximumZoom?: number
  /** How elevation is packed into the tiles' colours. */
  factors: DemUnpackFactors
  /** Starts the terrain worker; null builds meshes on the main thread. Default: the worker shipped with the library. */
  createWorker?: (() => Worker) | null
  /** Image decoder for the main-thread path (tests). Default: the browser's. */
  decodeImage?: DemImageDecoder
  /** Called once a TileJSON is read, before tiles load (for its attribution). */
  onTileJson?: (info: TileJsonInfo) => void
  /** Ground below this height, metres, is drawn at it (a flat sea over bathymetry). Default: none. */
  floorHeightMeters?: number | null
  /**
   * The deepest zoom whose tiles hold the seafloor (`RasterDemSource.seafloorMaximumZoom`): with `floorHeightMeters`,
   * a deeper tile's sea filled with the floor takes its true heights from its ancestor at this zoom. Default: none.
   */
  seafloorMaximumZoom?: number
}

/**
 * A 3DTilesRenderer plugin building terrain from raster-dem tiles (Terrarium, Mapbox Terrain-RGB): an implicit Web
 * Mercator quadtree with region volumes and geometric errors like quantized-mesh terrain's.
 *
 * - Each tile is a 65 × 65 grid with skirts, decoded and built in a worker (`DemMeshBuilder`).
 * - Tiles deeper than the data (`maximumZoom`) read a part of their ancestor's raster, kept, until a cell spans a pixel.
 * - Web Mercator stops at about ±85.05°: two caps, built from the zoom 0 raster, close the globe at the poles.
 *
 * @example
 * ```ts
 * import { EarthTilesRenderer, RasterDemTerrainPlugin, createRasterDemWorker } from '@earthkit/globe/tiles'
 *
 * declare const tiles: EarthTilesRenderer
 *
 * // Terrarium tiles: elevation = (red * 256 + green + blue / 256) - 32768 metres.
 * tiles.registerPlugin(
 *   new RasterDemTerrainPlugin({
 *     url: 'https://example.com/terrarium/{z}/{x}/{y}.png',
 *     maximumZoom: 15,
 *     factors: { red: 256, green: 1, blue: 1 / 256, baseShift: 32768 },
 *     createWorker: createRasterDemWorker,
 *   }),
 * )
 * ```
 */
export class RasterDemTerrainPlugin {
  readonly name = 'RASTER_DEM_TERRAIN_PLUGIN'
  /** Before other plugins that parse content. */
  readonly priority = -1000
  protected tiles: TilesRendererLike | null = null
  protected template: string
  protected maximumZoom: number
  protected readonly builder: DemMeshBuilder
  /** Encoded rasters at the data's deepest zoom, by URL, least recently used first. */
  protected readonly retainedRasters = new Map<string, ArrayBuffer>()
  /** Levels drawn past the data's deepest zoom, known once a raster's size is: until a grid cell spans a pixel. */
  protected extraLevels: number | null = null
  /** Tiles that read their own URL, by URL: the ones whose parent can stand in when the server lacks them. */
  protected readonly tileCoordinates = new Map<string, TileCoordinates>()
  /** URLs the server lacks, and the ancestor whose raster stands in for each. */
  protected readonly substitutes = new Map<string, { x: number; y: number; z: number }>()
  /** Zooms already warned about missing tiles. */
  protected readonly warnedMissingZooms = new Set<number>()
  /** The rasters at `seafloorMaximumZoom` deeper tiles fill their sea from, encoded, by URL (null: none could load). */
  protected readonly seafloorRasters = new Map<string, Promise<ArrayBuffer | null>>()
  /** When the request for a seafloor raster last failed, by URL (`performance.now`, milliseconds). */
  protected readonly seafloorFailures = new Map<string, number>()

  constructor(protected readonly options: RasterDemTerrainPluginOptions) {
    this.template = options.url ?? ''
    this.maximumZoom = options.maximumZoom ?? 15
    this.builder = new DemMeshBuilder(options.factors, options.createWorker, options.decodeImage)
  }

  init(tiles: TilesRendererLike): void {
    this.tiles = tiles
    // The error target quantized-mesh terrain uses: both make tiles of the same width and sample count.
    tiles.errorTarget = 2
  }

  async loadRootTileset(): Promise<object> {
    const tiles = this.tiles!
    const { tileJsonUrl } = this.options

    if (tileJsonUrl !== undefined) {
      const absoluteUrl = absolute(tileJsonUrl, pageUrl())
      const response = (await tiles.invokeOnePlugin(plugin => plugin.fetchData?.(absoluteUrl, tiles.fetchOptions))) as Response

      if (!response.ok) throw new Error(`RasterDemSource: the TileJSON at ${absoluteUrl} answered ${response.status}; check the URL.`)

      const info = readTileJson(await response.json(), absoluteUrl, 'RasterDemSource')

      this.template = info.url
      if (this.options.maximumZoom === undefined && info.levels !== undefined) this.maximumZoom = info.levels - 1

      this.options.onTileJson?.(info)
    } else {
      this.template = absolute(this.template, pageUrl())
    }

    const level0 = this.createTile({ x: 0, y: 0, z: 0 }, null, INITIAL_MINIMUM_HEIGHT_METERS, INITIAL_MAXIMUM_HEIGHT_METERS)
    const tileset = {
      asset: { version: '1.0' },
      geometricError: Infinity,
      root: {
        refine: 'REPLACE',
        geometricError: Infinity,
        boundingVolume: { region: [-Math.PI, -Math.PI / 2, Math.PI, Math.PI / 2, INITIAL_MINIMUM_HEIGHT_METERS, INITIAL_MAXIMUM_HEIGHT_METERS] },
        children: [level0, this.createCap('north'), this.createCap('south')],
      },
    }

    tiles.preprocessTileset(tileset, tiles.rootURL)

    return tileset
  }

  /**
   * Serves the rasters kept for tiles deeper than the data, instead of a new request. A tile the server lacks (404, 204:
   * past its last zoom or outside its bounds) is served its nearest ancestor's raster, so the terrain stays whole.
   */
  fetchData(url: string, options?: RequestInit): ArrayBuffer | Promise<Response | ArrayBuffer> | undefined {
    const retained = this.takeRetained(url)

    if (retained !== undefined) return retained

    const substitute = this.substitutes.get(url)

    if (substitute !== undefined) return this.fetchAncestor(url, { x: substitute.x, y: substitute.y, z: substitute.z + 1 }, options)

    const coordinates = this.tileCoordinates.get(url)

    if (coordinates === undefined || coordinates.z === 0) return undefined

    return fetch(url, options).then(response => {
      if (!MISSING_TILE_STATUSES.has(response.status)) return response

      this.warnMissing(coordinates.z)

      return this.fetchAncestor(url, coordinates, options, response)
    })
  }

  // oxlint-disable-next-line max-params -- 3DTilesRenderer calls the plugin hook parseToMesh with these five
  parseToMesh(buffer: ArrayBuffer, tile: Tile & DemTile, _extension: string, url: string, abortSignal: AbortSignal): Promise<Object3D | null> | undefined {
    // Not a promise: other plugins get the tiles this one did not make.
    if (!isMadeDemTile(tile)) return undefined

    return this.parseDemTile(buffer, tile, url, abortSignal)
  }

  protected async parseDemTile(buffer: ArrayBuffer, tile: MadeDemTile, url: string, abortSignal: AbortSignal): Promise<Object3D | null> {
    const info = tile[DEM_TILE]
    const substitute = this.substitutes.get(url)

    if (substitute !== undefined && info.sourceZ === info.z) {
      info.sourceX = substitute.x
      info.sourceY = substitute.y
      info.sourceZ = substitute.z
    }

    // Keep the raster when descendants will read it: at the data's deepest zoom, or standing in for a missing tile.
    if (info.cap === null && (info.z >= this.maximumZoom || info.sourceZ < info.z)) {
      this.retainRaster(this.tileUrl(info.sourceX, info.sourceY, info.sourceZ), buffer)
    }

    const task = this.taskFor(tile, info)
    const seafloorBytes = task.kind === 'tile' ? await this.seafloorFor(info, task, buffer) : undefined

    if (abortSignal.aborted) return null

    let surface: TerrainSurface

    try {
      // Transferred to the worker: the tile renderer does not read the buffer again, and `retainRaster` kept a copy.
      surface = await this.builder.build(buffer, task, seafloorBytes)
    } catch (error) {
      if ((error as Error).name === 'AbortError' || abortSignal.aborted) return null

      throw new Error(
        `RasterDemSource: the elevation tile ${url} could not be decoded (${(error as Error).message}); check that the URL serves PNG or WebP tiles in the source's encoding.`,
        { cause: error },
      )
    }

    if (abortSignal.aborted) return null

    this.extraLevels ??= Math.max(0, Math.round(Math.log2(surface.rasterWidth / DEM_TILE_SEGMENTS)))
    const region = tile.boundingVolume.region

    region[4] = surface.minimumHeightMeters
    region[5] = surface.maximumHeightMeters
    ;(
      (tile as unknown as { engineData: unknown }).engineData as { boundingVolume: { setRegionData(ellipsoid: unknown, ...region: number[]): void } }
    ).boundingVolume.setRegionData(this.tiles!.ellipsoid, ...region)
    if (info.cap === null) this.expandChildren(tile, info, surface)

    return createMesh(surface)
  }

  dispose(): void {
    this.builder.dispose()
    this.retainedRasters.clear()
    this.seafloorRasters.clear()
    this.seafloorFailures.clear()
  }

  protected taskFor(tile: DemTile, info: DemTileInfo): DemTask {
    const floorHeightMeters = this.options.floorHeightMeters ?? null

    if (info.cap !== null) {
      return {
        kind: 'cap',
        north: info.cap === 'north',
        rings: CAP_RINGS,
        segments: CAP_SEGMENTS,
        skirtLengthMeters: CAP_SKIRT_LENGTH_METERS,
        floorHeightMeters,
      }
    }

    const scale = 2 ** (info.z - info.sourceZ)
    const west = (info.x - info.sourceX * scale) / scale
    const top = (info.y - info.sourceY * scale) / scale

    return {
      kind: 'tile',
      x: info.x,
      y: info.y,
      z: info.z,
      subview: [west, top, west + 1 / scale, top + 1 / scale],
      segments: DEM_TILE_SEGMENTS,
      skirtLengthMeters: info.y === 0 || info.y === 2 ** info.z - 1 ? Math.max(tile.geometricError, POLAR_EDGE_SKIRT_LENGTH_METERS) : tile.geometricError,
      floorHeightMeters,
    }
  }

  /**
   * The seafloor raster a tile deeper than `seafloorMaximumZoom` fills its sea from (a copy, to transfer), setting the
   * task's `seafloorSubview`; none for a tile whose own raster holds the seafloor, or when it cannot load. A tile at
   * that zoom keeps its own raster for its descendants.
   */
  protected async seafloorFor(info: DemTileInfo, task: DemTask & { kind: 'tile' }, buffer: ArrayBuffer): Promise<ArrayBuffer | undefined> {
    const zoom = this.options.seafloorMaximumZoom

    if (zoom === undefined || task.floorHeightMeters === null || task.floorHeightMeters === undefined) return undefined

    if (info.sourceZ === zoom && info.z === zoom) this.keepSeafloor(this.tileUrl(info.x, info.y, zoom), Promise.resolve(buffer.slice(0)))

    if (info.sourceZ <= zoom) return undefined

    const scale = 2 ** (info.z - zoom)
    const ancestorX = Math.floor(info.x / scale)
    const ancestorY = Math.floor(info.y / scale)
    const west = (info.x - ancestorX * scale) / scale
    const top = (info.y - ancestorY * scale) / scale
    const url = this.tileUrl(ancestorX, ancestorY, zoom)
    let raster = this.seafloorRasters.get(url)

    if (raster !== undefined) this.keepSeafloor(url, raster)
    else {
      // A server that failed is asked again only after a while, not by every tile under it.
      const failedAt = this.seafloorFailures.get(url)

      if (failedAt !== undefined && performance.now() - failedAt < SEAFLOOR_RETRY_MILLISECONDS) return undefined

      raster = fetch(url, this.tiles?.fetchOptions)
        .then(response => (response.ok ? response.arrayBuffer() : null))
        .catch(() => null)
      this.keepSeafloor(url, raster)
    }

    const bytes = await raster

    if (bytes === null) {
      if (this.seafloorRasters.get(url) === raster) {
        this.seafloorRasters.delete(url)
        this.seafloorFailures.set(url, performance.now())
      }

      return undefined
    }

    task.seafloorSubview = [west, top, west + 1 / scale, top + 1 / scale]

    return bytes.slice(0)
  }

  protected keepSeafloor(url: string, raster: Promise<ArrayBuffer | null>): void {
    this.seafloorRasters.delete(url)
    this.seafloorRasters.set(url, raster)
    while (this.seafloorRasters.size > SEAFLOOR_RASTER_COUNT) this.seafloorRasters.delete(this.seafloorRasters.keys().next().value!)
  }

  protected takeRetained(url: string): ArrayBuffer | undefined {
    const retained = this.retainedRasters.get(url)

    if (retained === undefined) return undefined

    this.retainedRasters.delete(url)
    this.retainedRasters.set(url, retained)

    return retained.slice(0)
  }

  /** The raster of the nearest ancestor (above zoom `z`) the server has, kept or fetched; `fallback` when none answers. */
  protected async fetchAncestor(
    url: string,
    { x, y, z }: TileCoordinates,
    options: RequestInit | undefined,
    fallback?: Response,
  ): Promise<Response | ArrayBuffer> {
    let response = fallback
    let ancestorX = x
    let ancestorY = y

    for (let level = z - 1; level >= 0; level--) {
      ancestorX >>= 1
      ancestorY >>= 1
      const ancestorUrl = this.tileUrl(ancestorX, ancestorY, level)
      const retained = this.takeRetained(ancestorUrl)

      if (retained === undefined) {
        response = await fetch(ancestorUrl, options)
        if (MISSING_TILE_STATUSES.has(response.status)) continue

        if (!response.ok) return response
      }

      this.substitutes.set(url, { x: ancestorX, y: ancestorY, z: level })

      return retained ?? response!.arrayBuffer()
    }

    return response ?? fetch(url, options)
  }

  protected warnMissing(z: number): void {
    if (this.warnedMissingZooms.has(z)) return

    this.warnedMissingZooms.add(z)
    console.warn(
      `RasterDemSource: the server has no elevation tiles at zoom ${z} here (404); their parents' rasters stand in. ` +
        `If the server stops at zoom ${z - 1}, set maximumZoom to ${z - 1} to skip these requests.`,
    )
  }

  protected retainRaster(url: string, buffer: ArrayBuffer): void {
    this.retainedRasters.delete(url)
    this.retainedRasters.set(url, buffer.slice(0))
    while (this.retainedRasters.size > RETAINED_RASTER_COUNT) this.retainedRasters.delete(this.retainedRasters.keys().next().value!)
  }

  /** Adds a loaded tile's four children, once: kept when the tile unloads, like a static tile set's. */
  protected expandChildren(tile: DemTile, info: DemTileInfo, surface: TerrainSurface): void {
    if (tile[CHILDREN_EXPANDED] === true) return

    tile[CHILDREN_EXPANDED] = true
    // Past the data (its deepest zoom, or an ancestor standing in for a missing tile), children read the same raster
    // until a cell spans a pixel.
    const pastData = info.z >= this.maximumZoom || info.sourceZ < info.z

    if (pastData && info.z >= info.sourceZ + (this.extraLevels ?? 0)) return

    const source = pastData ? info : null
    // Children start from this tile's heights, widened: their finer grids reach peaks and pits this one smooths over.
    const margin = Math.max(100, 0.25 * (surface.maximumHeightMeters - surface.minimumHeightMeters))

    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        tile.children.push(
          this.createTile(
            { x: 2 * info.x + dx, y: 2 * info.y + dy, z: info.z + 1 },
            source,
            surface.minimumHeightMeters - margin,
            surface.maximumHeightMeters + margin,
          ),
        )
      }
    }
  }

  protected createTile({ x, y, z }: TileCoordinates, source: DemTileInfo | null, minimumHeightMeters: number, maximumHeightMeters: number): DemTile {
    const { west, south, east, north } = webMercatorTileBounds(x, y, z)
    const sourceX = source?.sourceX ?? x
    const sourceY = source?.sourceY ?? y
    const sourceZ = source?.sourceZ ?? z

    if (source === null) this.tileCoordinates.set(this.tileUrl(x, y, z), { x, y, z })

    return {
      refine: 'REPLACE',
      geometricError: demTileGeometricError(x, y, z, DEM_TILE_SEGMENTS),
      boundingVolume: { region: [west, south, east, north, minimumHeightMeters, maximumHeightMeters] },
      content: { uri: this.tileUrl(sourceX, sourceY, sourceZ) },
      children: [],
      [DEM_TILE]: { x, y, z, sourceX, sourceY, sourceZ, cap: null },
    }
  }

  protected createCap(cap: 'north' | 'south'): DemTile {
    const region =
      cap === 'north'
        ? [-Math.PI, WEB_MERCATOR_MAX_LATITUDE_RADIANS, Math.PI, Math.PI / 2]
        : [-Math.PI, -Math.PI / 2, Math.PI, -WEB_MERCATOR_MAX_LATITUDE_RADIANS]

    return {
      refine: 'REPLACE',
      geometricError: 0,
      boundingVolume: { region: [...region, INITIAL_MINIMUM_HEIGHT_METERS, INITIAL_MAXIMUM_HEIGHT_METERS] },
      // The cap reads the zoom 0 raster's edge row.
      content: { uri: this.tileUrl(0, 0, 0) },
      children: [],
      [DEM_TILE]: { x: 0, y: 0, z: 0, sourceX: 0, sourceY: 0, sourceZ: 0, cap },
    }
  }

  protected tileUrl(x: number, y: number, z: number): string {
    return this.template
      .replaceAll('{z}', String(z))
      .replaceAll('{x}', String(x))
      .replaceAll('{y}', String(y))
      .replaceAll('{-y}', String(2 ** z - 1 - y))
  }
}

const createMesh = ({ positions, normals, uvs, indices, center, elevations }: TerrainSurface): Mesh => {
  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new BufferAttribute(normals, 3))
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2))
  // The true heights where the floor lifted the ground: `FlatMapPlugin` writes them into `terrainSurface`.
  if (elevations !== undefined) geometry.setAttribute(TERRAIN_ELEVATION_ATTRIBUTE, new BufferAttribute(elevations, 1))

  geometry.setIndex(new BufferAttribute(indices, 1))
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  // Replaced by the terrain's material (TileMaterialReplacementPlugin).
  const mesh = new Mesh(geometry, new MeshBasicMaterial())

  mesh.position.set(...center)

  return mesh
}

/** The page's address to resolve relative URLs against; none outside a page (absolute URLs only). */
const pageUrl = (): string | undefined => {
  return typeof location === 'undefined' ? undefined : location.href
}

/**
 * Resolves a URL or template against a base, keeping `{z}`-style placeholders (`new URL` would percent-encode them).
 * Without a base (outside a page) a relative URL cannot be resolved: it throws, naming the fix.
 */
const absolute = (url: string, base: string | undefined): string => {
  if (base === undefined && !URL.canParse(url)) {
    throw new Error(`RasterDemSource: the URL ${url} is relative and there is no page to resolve it against; pass an absolute URL.`)
  }

  return new URL(url.replaceAll('{', '__open__').replaceAll('}', '__close__'), base).href.replaceAll('__open__', '{').replaceAll('__close__', '}')
}
