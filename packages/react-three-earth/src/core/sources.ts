import { QuantizedMeshPlugin } from '3d-tiles-renderer/three/plugins'
import type { Texture } from 'three'
import { SRGBColorSpace, TextureLoader, VideoTexture } from 'three'

import { AttributionTracker, type AttributionProvider } from './attribution.js'
import { XYZImageryOverlay } from '../tiles/imagery/XYZImageryOverlay.js'
import { GeoreferencedImageOverlay, validateCorners, type GeoreferencedCorners } from '../tiles/imagery/GeoreferencedImageOverlay.js'
import { QuantizedMeshVersionPlugin } from '../tiles/QuantizedMeshVersionPlugin.js'
import { TerrainWaterMaskPlugin } from '../tiles/terrainWaterMask.js'
import { RasterDemTerrainPlugin } from '../tiles/RasterDemTerrainPlugin.js'
import { demUnpackFactors, type DemEncoding, type DemUnpackFactors } from '../vector/raster/rasterTiles.js'

/** Anything that can feed a `Terrain`: a root URL plus the 3DTilesRenderer plugins that read it. */
export interface TerrainSource extends Partial<AttributionProvider> {
  readonly kind: 'terrain'
  /** The URL the tile renderer starts from. */
  readonly url: string
  /** Plugins this source needs on the tile renderer. Called once per `Terrain`. */
  createPlugins(): object[]
}

/** Anything that can feed an `Imagery` layer. */
export interface ImagerySource extends Partial<AttributionProvider> {
  readonly kind: 'imagery'
  /** Creates the overlay draped on terrain tiles. Called once per `Imagery`. */
  createOverlay(options: { opacity: number }): unknown
}

/**
 * What a `QuantizedMeshSource` reads: the tileset's URL, and how its skirts, water mask and credit work.
 */
export interface QuantizedMeshSourceOptions {
  /**
   * The tileset root, the folder that holds `layer.json`.
   * @example 'https://terrain.reearth.land/cesium-mesh/ellipsoid/'
   */
  url: string
  /** Skirt length hiding cracks between tiles of different levels. Default: chosen per tile by 3DTilesRenderer. */
  skirtLengthMeters?: number
  /** Smooths normals along skirts. Default: true. */
  smoothSkirtNormals?: boolean
  /**
   * Reads the tiles' water mask (the quantized-mesh `watermask` extension, asked for when `layer.json` lists it) into
   * `terrainWaterMask`, for terrain materials. Tiles without one are land. False leaves the mask unread, though the tiles
   * still carry it when `layer.json` lists the extension. Change it later with `setWaterMask`; `<QuantizedMeshWaterMask>`
   * does in React. Default: true.
   */
  waterMask?: boolean
  /**
   * Credit for the data, shown by `AttributionControl` and returned by `Earth.getAttributions()`. Plain text, or
   * HTML where only `<a href="https://…">` links are kept.
   * @example '<a href="https://reearth.io">Re:Earth</a> Terrain'
   */
  attribution?: string | readonly string[]
}

/**
 * Terrain in Cesium's quantized-mesh-1.0 format (TMS, geographic tiling), such as Re:Earth Terrain or
 * Cesium World Terrain.
 *
 * Heights must be ellipsoidal (WGS84) to sit on the globe; Re:Earth Terrain's `ellipsoid` endpoint
 * already adds the EGM2008 geoid.
 *
 * @example
 * ```ts
 * import { QuantizedMeshSource, Terrain } from '@earthkit/globe'
 *
 * const terrain = new Terrain({
 *   sources: [new QuantizedMeshSource({ url: 'https://terrain.reearth.land/cesium-mesh/ellipsoid/', attribution: 'Re:Earth Terrain' })],
 * })
 * ```
 */
export class QuantizedMeshSource extends AttributionTracker implements TerrainSource {
  readonly kind = 'terrain'
  readonly url: string
  readonly skirtLengthMeters: number | undefined
  readonly smoothSkirtNormals: boolean
  protected waterMaskValue: boolean
  protected maskPlugin: TerrainWaterMaskPlugin | null = null

  constructor({ url, skirtLengthMeters, smoothSkirtNormals = true, waterMask = true, attribution }: QuantizedMeshSourceOptions) {
    super(attribution)
    this.url = url.endsWith('/') ? url : `${url}/`
    this.skirtLengthMeters = skirtLengthMeters
    this.smoothSkirtNormals = smoothSkirtNormals
    this.waterMaskValue = waterMask
  }

  /** Whether the tiles' water mask is read into `terrainWaterMask`. */
  get waterMask(): boolean {
    return this.waterMaskValue
  }

  /**
   * Reads the tiles' water mask or leaves it unread, from the tiles loaded next: tiles already on screen keep what they
   * were given, so set it before the source is added, or load the source again to apply it everywhere.
   * @example source.setWaterMask(true)
   */
  setWaterMask(enabled: boolean): void {
    this.waterMaskValue = enabled
    this.maskPlugin?.setTileMasks(enabled)
  }

  createPlugins(): object[] {
    // Always there, so the mask can be switched on later without a new source.
    this.maskPlugin = new TerrainWaterMaskPlugin({ tileMasks: this.waterMaskValue })

    return [
      new QuantizedMeshPlugin({
        useRecommendedSettings: true,
        smoothSkirtNormals: this.smoothSkirtNormals,
        ...(this.skirtLengthMeters !== undefined ? { skirtLength: this.skirtLengthMeters } : {}),
      }),
      new QuantizedMeshVersionPlugin(),
      this.maskPlugin,
    ]
  }
}

/**
 * What a `RasterDemSource` reads: the elevation tiles' URL or TileJSON, and how their heights are encoded.
 */
export interface RasterDemSourceOptions {
  /**
   * URL template of elevation tiles (PNG or WebP, Web Mercator XYZ) with `{z}`, `{x}` and `{y}` (or `{-y}` for TMS
   * rows). Pass this or `tileJsonUrl`.
   * @example 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
   */
  url?: string
  /** A TileJSON document describing the tiles, instead of `url`: its `tiles`, `maxzoom`, `scheme` and `attribution` are read. */
  tileJsonUrl?: string
  /**
   * How heights are packed into the tiles' colours, as MapLibre's `raster-dem` source: `'terrarium'`
   * (`R × 256 + G + B / 256 − 32768`), `'mapbox'` (Terrain-RGB, `(R × 65536 + G × 256 + B) × 0.1 − 10000`) or
   * `'custom'` (`redFactor`, `greenFactor`, `blueFactor`, `baseShift`). Default: 'mapbox', as in MapLibre.
   */
  encoding?: DemEncoding
  /** `custom` encoding: elevation = R × redFactor + G × greenFactor + B × blueFactor − baseShift. Default: 1. */
  redFactor?: number
  greenFactor?: number
  blueFactor?: number
  /** Default: 0. */
  baseShift?: number
  /**
   * The deepest zoom the server has. Deeper tiles reuse its rasters (no request) until a mesh cell spans a pixel.
   * Default: the TileJSON's `maxzoom`, or 15 (Terrarium's and most Terrain-RGB servers' last level is 12 to 15).
   */
  maximumZoom?: number
  /**
   * Starts the terrain worker, which decodes tiles and builds their meshes. Default: the worker shipped with the
   * library. Pass your bundler's worker if it cannot follow `new URL(…, import.meta.url)`, or `null` to build on the
   * main thread.
   */
  createWorker?: (() => Worker) | null
  /**
   * Heights at or below it are water in `terrainWaterMask`, in metres (the tiles' heights above sea level: 0 is the
   * sea). Low land at or below it counts as water too (polders, Death Valley). Null: no water. Default: 0.
   */
  seaLevelMeters?: number | null
  /**
   * Draws the ground below `seaLevelMeters` at sea level, so the sea is flat where tiles hold bathymetry (Terrarium):
   * height queries, anchored elements and the camera then meet the sea's surface. `terrainElevationMeters` keeps the true depth,
   * for depth tints. Default: false (the seafloor's relief is drawn).
   */
  flattenBelowSeaLevel?: boolean
  /**
   * The deepest zoom whose tiles hold the seafloor, for `flattenBelowSeaLevel`. Some tiles stop holding it past a zoom
   * and fill the sea with sea level instead (Terrarium on AWS past zoom 10 near most coasts): a deeper tile that holds
   * only sea level at a point keeps the seafloor of its ancestor at this zoom in `terrainElevationMeters`, so the depth
   * a sea shows (`@earthkit/water`'s `depthFromElevation`) does not vanish as the camera comes close. The coast stays
   * the deeper tile's, and the ground as drawn does not change. Costs a request for that ancestor's tile where it is not
   * loaded. 10 for Terrarium on AWS. Default: none (each tile's own heights).
   */
  seafloorMaximumZoom?: number
  /**
   * Credit for the data, as `RasterTileSource`'s. Most elevation tiles require it.
   * @example 'Terrain: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen, AWS Terrain Tiles</a>'
   */
  attribution?: string | readonly string[]
}

/**
 * Terrain from elevation tiles: the `raster-dem` tiles MapLibre users have (Terrarium, Mapbox Terrain-RGB, MapTiler
 * Terrain), in Web Mercator XYZ tiling.
 *
 * Heights are taken as they are, above the WGS84 ellipsoid, while these tiles hold heights above sea level: the
 * terrain sits up to about 100 m off where quantized-mesh terrain with ellipsoidal heights puts it, which only shows
 * next to other geo-referenced 3D content. Web Mercator stops at about ±85.05°: caps built from the zoom 0 tile
 * close the globe at the poles. Not supported yet: TileJSON `bounds` and `minzoom` (tiles outside them fail to load).
 *
 * @example
 * ```ts
 * import { RasterDemSource, Terrain } from '@earthkit/globe'
 *
 * const terrain = new Terrain({
 *   sources: [new RasterDemSource({ url: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png', encoding: 'terrarium' })],
 * })
 * ```
 */
export class RasterDemSource extends AttributionTracker implements TerrainSource {
  readonly kind = 'terrain'
  /** The URL template, or the TileJSON URL. */
  readonly url: string
  readonly options: RasterDemSourceOptions
  readonly factors: DemUnpackFactors

  constructor(options: RasterDemSourceOptions) {
    super(options.attribution)
    const { url, tileJsonUrl } = options

    validateRasterDemSourceOptions(options)
    this.url = (url ?? tileJsonUrl)!
    this.options = options
    this.factors = demUnpackFactors(options)
  }

  createPlugins(): object[] {
    const { url, tileJsonUrl, maximumZoom, createWorker, seaLevelMeters = 0, flattenBelowSeaLevel = false, seafloorMaximumZoom } = this.options

    return [
      new RasterDemTerrainPlugin({
        factors: this.factors,
        ...(url !== undefined ? { url } : {}),
        ...(tileJsonUrl !== undefined ? { tileJsonUrl, onTileJson: info => this.setLoadedAttributions(info.attribution) } : {}),
        ...(maximumZoom !== undefined ? { maximumZoom } : {}),
        ...(createWorker !== undefined ? { createWorker } : {}),
        ...(flattenBelowSeaLevel && seaLevelMeters !== null ? { floorHeightMeters: seaLevelMeters } : {}),
        ...(seafloorMaximumZoom !== undefined ? { seafloorMaximumZoom } : {}),
      }),
      new TerrainWaterMaskPlugin({ seaLevelMeters }),
    ]
  }
}

/**
 * What a `RasterTileSource` reads: the tiles' URL template or TileJSON, and their size, projection and credit.
 */
export interface RasterTileSourceOptions {
  /**
   * URL template with `{z}`, `{x}` and `{y}` (or `{-y}` for TMS rows, counted from the south). Pass this or
   * `tileJsonUrl`.
   * @example 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
   */
  url?: string
  /**
   * A TileJSON document describing the tiles, instead of `url`: its `tiles` template, `maxzoom` (as `levels`, unless
   * given), `scheme` and `attribution` are read when the layer starts.
   * @example 'https://api.maptiler.com/tiles/satellite-v2/tiles.json?key=…'
   */
  tileJsonUrl?: string
  /** Number of zoom levels the server has. Default: 20, or the TileJSON's `maxzoom` + 1. */
  levels?: number
  /** Tile size in pixels. Default: 256. */
  tileDimensionPixels?: number
  /** Tiling projection. Default: 'EPSG:3857' (Web Mercator, what XYZ servers use). */
  projection?: 'EPSG:3857' | 'EPSG:4326'
  /**
   * Credit for the tiles, shown by `AttributionControl` and returned by `Earth.getAttributions()`. Plain text, or
   * HTML where only `<a href="https://…">` links are kept. Most tile servers require it.
   * @example '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
   */
  attribution?: string | readonly string[]
}

/**
 * Raster tiles from an XYZ URL template (OpenStreetMap, MapTiler raster, your own server), or from a TileJSON
 * document (`tileJsonUrl`).
 *
 * Tiles decode off the main thread and are composed onto terrain tiles on the GPU.
 *
 * @example
 * ```ts
 * import { Imagery, RasterTileSource } from '@earthkit/globe'
 *
 * const imagery = new Imagery({
 *   sources: [new RasterTileSource({ url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© OpenStreetMap contributors' })],
 * })
 * ```
 */
export class RasterTileSource extends AttributionTracker implements ImagerySource {
  readonly kind = 'imagery'
  /** The URL template; empty when the tiles come from `tileJsonUrl`. */
  readonly url: string
  readonly tileJsonUrl: string | undefined
  readonly levels: number
  readonly tileDimensionPixels: number
  readonly projection: 'EPSG:3857' | 'EPSG:4326'
  /** Whether the app gave `levels` (else a TileJSON's `maxzoom` sets them). */
  protected readonly levelsGiven: boolean

  constructor({ url, tileJsonUrl, levels, tileDimensionPixels = 256, projection = 'EPSG:3857', attribution }: RasterTileSourceOptions) {
    super(attribution)
    if ((url === undefined) === (tileJsonUrl === undefined)) {
      throw new Error('RasterTileSource: pass either `url` (a tile URL template) or `tileJsonUrl` (a TileJSON document).')
    }

    if (url !== undefined && (!url.includes('{z}') || !url.includes('{x}') || !/{-?y}/.test(url))) {
      throw new Error(
        `RasterTileSource: the url needs {z}, {x} and {y} (or {-y}) placeholders, got "${url}". ` +
          `For a TileJSON document, pass it as \`tileJsonUrl\`; for a WMS or WMTS service, use a WmsSource or a WmtsSource.`,
      )
    }

    this.url = url ?? ''
    this.tileJsonUrl = tileJsonUrl
    this.levels = levels ?? 20
    this.levelsGiven = levels !== undefined
    this.tileDimensionPixels = tileDimensionPixels
    this.projection = projection
  }

  createOverlay({ opacity }: { opacity: number }): XYZImageryOverlay {
    return new XYZImageryOverlay({
      // Replaced by the TileJSON's template before any tile loads.
      url: this.tileJsonUrl === undefined ? this.url : '{z}/{x}/{y}',
      ...(this.levelsGiven || this.tileJsonUrl === undefined ? { levels: this.levels } : {}),
      tileDimension: this.tileDimensionPixels,
      projection: this.projection,
      opacity,
      ...(this.tileJsonUrl !== undefined ? { tileJsonUrl: this.tileJsonUrl, onTileJson: info => this.setLoadedAttributions(info.attribution) } : {}),
    })
  }
}

export type { GeoreferencedCorners }

/**
 * What an `ImageSource` drapes: the picture's URL and the four corners it covers.
 */
export interface ImageSourceOptions {
  /**
   * The picture's URL (PNG, JPEG, WebP, SVG…). Served with CORS headers when it is on another origin.
   * @example 'https://example.com/survey.png'
   */
  url: string
  /**
   * The four corners as `[longitudeDegrees, latitudeDegrees]`, clockwise from the top-left: top-left, top-right,
   * bottom-right, bottom-left, as MapLibre's `coordinates`. Need not be a rectangle in longitude and latitude.
   */
  coordinates: GeoreferencedCorners
  /** Credit for the picture, same format as `RasterTileSource`'s. */
  attribution?: string | readonly string[]
}

/**
 * A picture stretched over four geographic corners, draped on the terrain: MapLibre's `image` source. It is
 * drawn into the terrain regions it covers with a projective quad, so it lines up with the map at every zoom, and
 * redrawn in place when `setUrl` or `setCoordinates` change it. Goes inside `<Imagery>`.
 *
 * @example
 * ```ts
 * import { Imagery, ImageSource } from '@earthkit/globe'
 *
 * const survey = new ImageSource({
 *   url: 'https://example.com/survey.png',
 *   coordinates: [
 *     [-80.425, 46.437],
 *     [-71.516, 46.437],
 *     [-71.516, 37.936],
 *     [-80.425, 37.936],
 *   ],
 * })
 * const imagery = new Imagery({ sources: [survey] })
 * ```
 */
export class ImageSource extends AttributionTracker implements ImagerySource {
  readonly kind = 'imagery'
  protected _url: string
  protected _coordinates: GeoreferencedCorners
  protected readonly overlays = new Set<GeoreferencedImageOverlay>()
  /** Pictures that failed to load, reported once per URL. */
  protected readonly failedUrls = new Set<string>()

  constructor({ url, coordinates, attribution }: ImageSourceOptions) {
    super(attribution)
    if (typeof url !== 'string' || url.length === 0) throw new Error("ImageSource: pass the picture's `url`.")

    validateCorners(coordinates, 'ImageSource')
    this._url = url
    this._coordinates = coordinates
  }

  get url(): string {
    return this._url
  }

  get coordinates(): GeoreferencedCorners {
    return this._coordinates
  }

  createOverlay({ opacity }: { opacity: number }): GeoreferencedImageOverlay {
    const overlay = new GeoreferencedImageOverlay({ coordinates: this._coordinates, opacity, label: 'ImageSource' })

    this.overlays.add(overlay)
    overlay.disposers.push(() => this.overlays.delete(overlay))
    this.load(overlay, this._url)

    return overlay
  }

  /** Shows another picture in the same corners, once it has loaded (the old one stays until then). */
  setUrl(url: string): void {
    if (url === this._url) return

    this._url = url
    for (const overlay of this.overlays) this.load(overlay, url)
  }

  /** Moves the picture, redrawing only the terrain it left and now covers. */
  setCoordinates(coordinates: GeoreferencedCorners): void {
    validateCorners(coordinates, 'ImageSource.setCoordinates')
    this._coordinates = coordinates
    for (const overlay of this.overlays) overlay.setCoordinates(coordinates)
  }

  protected load(overlay: GeoreferencedImageOverlay, url: string): void {
    const loader = new TextureLoader()

    loader.setCrossOrigin('anonymous')
    loader.load(
      url,
      texture => {
        // Superseded by a newer URL, or the overlay is gone.
        if (url !== this._url || !this.overlays.has(overlay)) {
          texture.dispose()

          return
        }

        texture.colorSpace = SRGBColorSpace
        const previous = (overlay as { loadedTexture?: Texture }).loadedTexture

        overlay.setTexture(texture)
        previous?.dispose()
        ;(overlay as { loadedTexture?: Texture }).loadedTexture = texture
        if (previous === undefined) overlay.disposers.push(() => (overlay as { loadedTexture?: Texture }).loadedTexture?.dispose())
      },
      undefined,
      () => {
        if (this.failedUrls.has(url)) return

        this.failedUrls.add(url)
        console.error(
          `ImageSource: the picture at ${url} did not load. Check the URL, and that a picture on another origin is served with CORS headers (Access-Control-Allow-Origin).`,
        )
      },
    )
  }
}

/**
 * What a `VideoSource` drapes: the video's URLs and the four corners it covers.
 */
export interface VideoSourceOptions {
  /**
   * Video URLs in preference order; the browser plays the first format it supports (for example an MP4 then a WebM).
   * Served with CORS headers when on another origin.
   * @example ['https://example.com/loop.mp4', 'https://example.com/loop.webm']
   */
  urls: readonly string[]
  /** The four corners, as `ImageSource`'s `coordinates`. */
  coordinates: GeoreferencedCorners
  /** Starts playing as soon as it can (muted, since browsers block unmuted autoplay). Default: true. */
  autoplay?: boolean
  /** Plays again from the start at the end. Default: true. */
  loop?: boolean
  /** Credit for the video, same format as `RasterTileSource`'s. */
  attribution?: string | readonly string[]
}

/**
 * A video stretched over four geographic corners, draped on the terrain: MapLibre's `video` source. Only the terrain
 * regions the video covers are redrawn, once per decoded frame and inside the imagery composition budget, and nothing
 * while it is paused. Goes inside `<Imagery>`. A video over a few regions is cheap; one covering the whole screen at 30
 * fps redraws every visible region 30 times a second.
 *
 * @example
 * ```ts
 * import { Imagery, VideoSource } from '@earthkit/globe'
 *
 * const loop = new VideoSource({
 *   urls: ['https://example.com/loop.mp4', 'https://example.com/loop.webm'],
 *   coordinates: [
 *     [-122.51, 37.77],
 *     [-122.51, 37.7],
 *     [-122.38, 37.7],
 *     [-122.38, 37.77],
 *   ],
 * })
 * const imagery = new Imagery({ sources: [loop] })
 * ```
 */
export class VideoSource extends AttributionTracker implements ImagerySource {
  readonly kind = 'imagery'
  readonly urls: readonly string[]
  readonly autoplay: boolean
  readonly loop: boolean
  protected _coordinates: GeoreferencedCorners
  protected element: HTMLVideoElement | null = null
  protected readonly overlays = new Set<GeoreferencedImageOverlay>()
  protected frameCallback: number | null = null
  /** Which kind `frameCallback` is: a video frame callback, or an animation frame (the retry). The ids are separate spaces. */
  protected frameCallbackIsVideo = false

  constructor({ urls, coordinates, autoplay = true, loop = true, attribution }: VideoSourceOptions) {
    super(attribution)
    if (!Array.isArray(urls) || urls.length === 0) throw new Error('VideoSource: pass `urls`, a list of video URLs (for example an MP4 and a WebM).')

    validateCorners(coordinates, 'VideoSource')
    this.urls = urls
    this.autoplay = autoplay
    this.loop = loop
    this._coordinates = coordinates
  }

  get coordinates(): GeoreferencedCorners {
    return this._coordinates
  }

  /** The `<video>` element, created with the first `Imagery` layer that uses the source; null before. Use it for `currentTime`, `playbackRate`, events. */
  get video(): HTMLVideoElement | null {
    return this.element
  }

  play(): Promise<void> {
    return this.element?.play() ?? Promise.resolve()
  }

  pause(): void {
    this.element?.pause()
  }

  setCoordinates(coordinates: GeoreferencedCorners): void {
    validateCorners(coordinates, 'VideoSource.setCoordinates')
    this._coordinates = coordinates
    for (const overlay of this.overlays) overlay.setCoordinates(coordinates)
  }

  createOverlay({ opacity }: { opacity: number }): GeoreferencedImageOverlay {
    const video = this.ensureElement()
    const overlay = new GeoreferencedImageOverlay({ coordinates: this._coordinates, opacity, label: 'VideoSource' })
    const texture = new VideoTexture(video)

    texture.colorSpace = SRGBColorSpace
    overlay.setTexture(texture)
    this.overlays.add(overlay)
    this.startFrameLoop()
    overlay.disposers.push(() => {
      this.overlays.delete(overlay)
      texture.dispose()
      if (this.overlays.size === 0) {
        this.stopFrameLoop()
        this.releaseElement()
      }
    })

    return overlay
  }

  protected ensureElement(): HTMLVideoElement {
    if (this.element !== null) return this.element

    const video = document.createElement('video')

    video.crossOrigin = 'anonymous'
    video.muted = true
    video.loop = this.loop
    video.playsInline = true
    video.preload = 'auto'
    for (const url of this.urls) {
      const source = document.createElement('source')

      source.src = url
      video.append(source)
    }

    // With `<source>` children the browser reports a failure on the last one, not on the video.
    video.lastElementChild?.addEventListener(
      'error',
      () =>
        console.error(
          `VideoSource: none of ${this.urls.join(', ')} could be played. Check the URLs, the formats the browser supports, and CORS headers on another origin.`,
        ),
      { once: true },
    )
    this.element = video
    if (this.autoplay) {
      video.play().catch((error: unknown) => {
        if ((error as Error).name === 'NotAllowedError') console.warn('VideoSource: the browser blocked autoplay; call `source.play()` from a user gesture.')
      })
    }

    return video
  }

  /** Stops decoding and downloading once no layer shows the video; a later layer makes a new element. */
  protected releaseElement(): void {
    const video = this.element

    if (video === null) return

    video.pause()
    video.replaceChildren()
    video.removeAttribute('src')
    video.load()
    this.element = null
  }

  /** One redraw per decoded frame (`requestVideoFrameCallback`; `requestAnimationFrame` where it is missing). */
  protected startFrameLoop(): void {
    const video = this.element

    if (video === null || this.frameCallback !== null) return

    let lastTime = -1
    const onFrame = (): void => {
      this.frameCallback = null
      if (this.overlays.size === 0) return

      // `VideoTexture` registered first, so it has flagged its upload before this redraw is queued. A frame that
      // arrives while the last one is still being drawn is skipped: replacing a draw in flight would starve the
      // regions on a slow device, so the video's rate follows what the compositor can draw.
      let drawing = false

      for (const overlay of this.overlays) drawing ||= overlay.recompositionsPending > 0

      const changed = video.currentTime !== lastTime

      if (!drawing && changed) {
        lastTime = video.currentTime
        for (const overlay of this.overlays) overlay.invalidate(overlay.layer.readBounds() ?? undefined)
      }

      // A skipped frame is retried each animation frame: a paused video fires no more video frame callbacks.
      schedule(drawing && changed)
    }
    const schedule = (retry = false): void => {
      this.frameCallbackIsVideo = !retry && 'requestVideoFrameCallback' in video
      this.frameCallback = this.frameCallbackIsVideo ? video.requestVideoFrameCallback(onFrame) : requestAnimationFrame(onFrame)
    }

    schedule()
  }

  protected stopFrameLoop(): void {
    if (this.frameCallback === null || this.element === null) return

    // Cancel only the kind that was scheduled (a retry uses an animation frame): the ids of the two are separate
    // integer spaces, so the other cancel could end an unrelated callback.
    if (this.frameCallbackIsVideo) this.element.cancelVideoFrameCallback(this.frameCallback)
    else cancelAnimationFrame(this.frameCallback)

    this.frameCallback = null
  }
}

/** Throws, stating the fix, when a `RasterDemSource`'s options do not fit together. */
const validateRasterDemSourceOptions = (options: RasterDemSourceOptions): void => {
  const { url, tileJsonUrl } = options

  if ((url === undefined) === (tileJsonUrl === undefined)) {
    throw new Error('RasterDemSource: pass either `url` (an elevation tile URL template) or `tileJsonUrl` (a TileJSON document).')
  }

  if (url !== undefined && (!url.includes('{z}') || !url.includes('{x}') || !/{-?y}/.test(url))) {
    throw new Error(
      `RasterDemSource: the url needs {z}, {x} and {y} (or {-y}) placeholders, got "${url}". For a TileJSON document, pass it as \`tileJsonUrl\`.`,
    )
  }

  validateRasterDemSeaLevel(options)
}

/** Throws, stating the fix, when a `RasterDemSource`'s sea level options do not fit together. */
const validateRasterDemSeaLevel = (options: RasterDemSourceOptions): void => {
  const { seaLevelMeters = 0, flattenBelowSeaLevel = false, seafloorMaximumZoom } = options

  if (seaLevelMeters !== null && !Number.isFinite(seaLevelMeters)) {
    throw new Error(`RasterDemSource: seaLevelMeters must be a finite number of metres, or null for no water, got ${seaLevelMeters}.`)
  }

  if (flattenBelowSeaLevel && seaLevelMeters === null) {
    throw new Error('RasterDemSource: flattenBelowSeaLevel needs a sea level; pass seaLevelMeters (0 for tiles holding heights above sea level).')
  }

  if (seafloorMaximumZoom !== undefined) {
    if (!Number.isInteger(seafloorMaximumZoom) || seafloorMaximumZoom < 0) {
      throw new Error(`RasterDemSource: seafloorMaximumZoom must be a zoom level, a whole number from 0 (10 for Terrarium on AWS), got ${seafloorMaximumZoom}.`)
    }

    if (!flattenBelowSeaLevel) throw new Error('RasterDemSource: seafloorMaximumZoom keeps the seafloor under a flat sea; pass flattenBelowSeaLevel too.')
  }
}

export { MapStyleSource, type MapStyleSourceOptions } from './MapStyleSource.js'
export { DEFAULT_WINDOW_LIGHTS, type WindowLights } from '../vector/extrusions/windowLights.js'
