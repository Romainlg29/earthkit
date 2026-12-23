import { XYZTilesOverlay } from '3d-tiles-renderer/three/plugins'
import { DataTexture, MathUtils, SRGBColorSpace, Texture } from 'three'

import type { GeographicBounds } from '../../core/camera.js'
import {
  composeRegionsOnGpu,
  forEachTileInBounds,
  type GpuRegionComposition,
  type NormalizedRange,
  type TiledRegionImageSourceLike,
  type TilingSchemeLike,
} from './composeRegionsOnGpu.js'
import type { ImageryCompositor } from './ImageryCompositor.js'
import { WEB_MERCATOR_MAX_LATITUDE_DEGREES } from '../../view/webMercatorShared.js'
import { setRegionVisibleBalanced } from '../regionVisibility.js'

/** An overlay that composes on the GPU when the plugin it is added to gives it a compositor. */
export interface GpuComposedOverlay {
  compositor: ImageryCompositor | null
}

/**
 * Whether an overlay takes a compositor.
 *
 * @internal
 */
export const isGpuComposedOverlay = (overlay: unknown): overlay is GpuComposedOverlay => {
  return typeof overlay === 'object' && overlay !== null && 'compositor' in overlay
}

/** What a TileJSON document gives an XYZ overlay. */
export interface TileJsonInfo {
  /** The first tile URL template, absolute, with a TMS `scheme` turned into `{-y}`. */
  url: string
  /** `maxzoom + 1`, when the TileJSON has a `maxzoom`. */
  levels: number | undefined
  attribution: string | undefined
}

/** Options of 3DTilesRenderer's `XYZTilesOverlay`, plus a TileJSON document to read the tiles from. */
export type XYZImageryOverlayOptions = ConstructorParameters<typeof XYZTilesOverlay>[0] & {
  /** A TileJSON URL: its `tiles`, `maxzoom` and `scheme` replace `url` and `levels` when the overlay starts. */
  tileJsonUrl?: string
  /** Called once the TileJSON is read, before tiles load (for its attribution). */
  onTileJson?: (info: TileJsonInfo) => void
  /** Gives each tile's address instead of `url`; rows count from the north. */
  getTileUrl?: (x: number, y: number, level: number) => string
  /**
   * Makes each tile's picture instead of downloading one (pixels read from a file, drawn in a worker…); rows count from the
   * north, and the bitmap's first row is its southern edge (`imageOrientation: 'flipY'`). Null leaves the tile empty.
   */
  loadTile?: (x: number, y: number, level: number, signal: AbortSignal) => Promise<ImageBitmap | null>
  /** Where there is data: no tile is asked for outside. */
  bounds?: GeographicBounds
  /** Runs before any tile loads, for a source that opens its data first: what it resolves with replaces `levels` and `bounds`. */
  prepare?: () => Promise<{ levels: number; bounds: GeographicBounds }>
}

/** The parts of upstream's `XYZImageSource` replaced here. */
interface TileImageSource {
  url: string
  levels: number | unknown[]
  tiling: TilingSchemeLike & { setContentBounds(west: number, south: number, east: number, north: number): void }
  getUrl(x: number, y: number, level: number): string
  fetchItem(tokens: number[], signal: AbortSignal): Promise<Texture>
  fetchData(url: string, options: RequestInit): Promise<Response>
  has(...tokens: number[]): boolean
  lock(...tokens: number[]): unknown
  release(...tokens: number[]): void
}

/** Whether a server that answers so may well answer with the tile a moment later. */
const isTemporaryFailure = (status: number): boolean => {
  return status >= 500 || status === 429 || status === 408
}

/**
 * Whether a tile failed because the answer was no picture: a 404.
 *
 * @internal
 */
export const isMissingPicture = (error: unknown): boolean => (error as Error | undefined)?.name === 'InvalidStateError'

/** A tile's texture as upstream makes it: no mipmaps, sRGB. Null becomes one without a picture. */
const textureOfTile = (bitmap: ImageBitmap | null): Texture => {
  const texture = bitmap === null ? new DataTexture(new Uint8Array(4), 1, 1) : new Texture(bitmap)

  texture.generateMipmaps = false
  texture.colorSpace = SRGBColorSpace
  texture.needsUpdate = true

  return texture
}

/**
 * Reads a TileJSON document's tile template, zoom levels and attribution. Throws an error that states the fix.
 *
 * @internal
 */
export const readTileJson = (tileJson: unknown, tileJsonUrl: string, sourceName = 'RasterTileSource'): TileJsonInfo => {
  const { tiles, maxzoom, scheme, attribution } = (tileJson ?? {}) as { tiles?: unknown; maxzoom?: unknown; scheme?: unknown; attribution?: unknown }
  const template = Array.isArray(tiles) ? tiles.find((entry): entry is string => typeof entry === 'string') : undefined

  if (template === undefined) {
    throw new Error(
      `${sourceName}: the TileJSON at ${tileJsonUrl} has no \`tiles\`; pass a TileJSON with a tile URL template, or the template itself as \`url\`.`,
    )
  }

  // `new URL` percent-encodes braces: protect the placeholders through the resolution.
  const absolute = new URL(template.replaceAll('{', '__open__').replaceAll('}', '__close__'), tileJsonUrl).href
    .replaceAll('__open__', '{')
    .replaceAll('__close__', '}')

  return {
    url: scheme === 'tms' ? absolute.replaceAll('{y}', '{-y}') : absolute,
    levels: typeof maxzoom === 'number' ? maxzoom + 1 : undefined,
    attribution: typeof attribution === 'string' ? attribution : undefined,
  }
}

/**
 * 3DTilesRenderer's `XYZTilesOverlay`, composing each terrain tile's texture on the GPU instead of on a
 * main-thread canvas. Source tiles are still fetched and decoded upstream (`createImageBitmap`, which decodes
 * off the main thread).
 *
 * @example
 * ```ts
 * import { ImageOverlayPlugin, XYZImageryOverlay } from '@earthkit/globe/tiles'
 *
 * declare const overlays: ImageOverlayPlugin
 *
 * overlays.addOverlay(new XYZImageryOverlay({ url: 'https://example.com/imagery/{z}/{x}/{y}.png', levels: 18, projection: 'EPSG:3857' }))
 * // Or read the template and zoom range from a TileJSON document.
 * overlays.addOverlay(new XYZImageryOverlay({ tileJsonUrl: 'https://example.com/imagery.json', url: '', projection: 'EPSG:3857' }))
 * ```
 */
export class XYZImageryOverlay extends XYZTilesOverlay implements GpuComposedOverlay {
  /** Set by `ImageOverlayPlugin` when the overlay is added to it. Null composes on a canvas, as upstream. */
  compositor: ImageryCompositor | null = null

  declare regionImageSource: TiledRegionImageSourceLike | null
  declare imageSource: TileImageSource
  /** Upstream `ImageOverlay.fetch`: goes through 3DTilesRenderer's download queue and `preprocessURL`. */
  declare projection: { isMercator: boolean }
  declare fetch: (url: string, options?: RequestInit) => Promise<Response>
  declare fetchOptions: RequestInit | undefined
  protected regionComposition: GpuRegionComposition | null = null
  protected readonly tileJsonUrl: string | undefined
  protected readonly onTileJson: ((info: TileJsonInfo) => void) | undefined
  /** Whether the app gave `levels`: then the TileJSON's `maxzoom` does not replace them. */
  protected readonly levelsGiven: boolean
  protected readonly prepare: XYZImageryOverlayOptions['prepare']
  protected bounds: GeographicBounds | undefined
  /** Tiles whose last download failed, but for those the server does not have. */
  protected readonly failedImages = new Set<string>()

  constructor({ tileJsonUrl, onTileJson, getTileUrl, loadTile, bounds, prepare, ...options }: XYZImageryOverlayOptions) {
    super(options)
    this.bounds = bounds
    this.prepare = prepare
    if (getTileUrl !== undefined) this.imageSource.getUrl = getTileUrl

    if (loadTile !== undefined) {
      this.imageSource.fetchItem = async ([x = 0, y = 0, level = 0], signal) => textureOfTile(await loadTile(x, y, level, signal))
    }

    this.tileJsonUrl = tileJsonUrl
    this.onTileJson = onTileJson
    this.levelsGiven = options.levels !== undefined
  }

  // Upstream `TiledImageOverlay._init` creates the region source; it is private API (pinned to 0.5.x).
  async _init(): Promise<void> {
    if (this.tileJsonUrl !== undefined) await this.loadTileJson(this.tileJsonUrl)

    if (this.prepare !== undefined) {
      const { levels, bounds } = await this.prepare()

      this.imageSource.levels = levels
      this.bounds = bounds
    }

    await upstream._init.call(this)
    this.imageSource.fetchData = (url, options) => this.fetchTile(url, options)
    this.noteFailedImages(this.imageSource)
    if (this.bounds !== undefined) this.limitToBounds(this.bounds)

    if (this.regionImageSource !== null) this.regionComposition = composeRegionsOnGpu(this.regionImageSource, () => this.compositor)
  }

  /** Upstream takes any answer for a picture: a failure of the server is told apart here, so its tile is asked for again. */
  protected async fetchTile(url: string, options: RequestInit): Promise<Response> {
    const response = await this.fetch(url, options)

    if (isTemporaryFailure(response.status)) throw new Error(`RasterTileSource: an imagery tile answered ${response.status}; check its server.`)

    return response
  }

  protected noteFailedImages(imageSource: TileImageSource): void {
    const fetchItem = imageSource.fetchItem.bind(imageSource)

    imageSource.fetchItem = async (tokens, signal) => {
      const key = tokens.join('_')

      this.failedImages.delete(key)
      try {
        return await fetchItem(tokens, signal)
      } catch (error) {
        if (!isMissingPicture(error) && !signal.aborted) this.failedImages.add(key)

        throw error
      }
    }
  }

  /**
   * Holds the tiles of a texture that failed, but for those that failed themselves, so asking for it again downloads only
   * these. Returns what lets go of them, to call once it is asked for again.
   *
   * @internal
   */
  keepImages(range: NormalizedRange): () => void {
    const { imageSource } = this
    const kept: number[][] = []

    forEachTileInBounds(range, upstream.calculateLevel.call(this, range), imageSource.tiling, (...tokens) => {
      if (this.failedImages.has(tokens.join('_')) || !imageSource.has(...tokens)) return

      // A tile the server does not have is held as the failure it is.
      void Promise.resolve(imageSource.lock(...tokens)).catch(() => {})
      kept.push(tokens)
    })

    return () => {
      for (const tokens of kept) if (imageSource.has(...tokens)) imageSource.release(...tokens)
    }
  }

  /** Bounds across the antimeridian keep every longitude: upstream's are one interval. */
  protected limitToBounds({ westDegrees, southDegrees, eastDegrees, northDegrees }: GeographicBounds): void {
    const crosses = westDegrees > eastDegrees || eastDegrees > 180
    const limit = this.projection.isMercator ? WEB_MERCATOR_MAX_LATITUDE_DEGREES : 90
    const latitudes = [southDegrees, northDegrees].map(degrees => MathUtils.clamp(degrees, -limit, limit) * MathUtils.DEG2RAD)
    const west = crosses ? -Math.PI : Math.max(westDegrees, -180) * MathUtils.DEG2RAD
    const east = crosses ? Math.PI : eastDegrees * MathUtils.DEG2RAD

    this.imageSource.tiling.setContentBounds(west, latitudes[0]!, east, latitudes[1]!)
  }

  /**
   * Points the image source at the TileJSON's tiles before upstream initialises it. Its `minzoom` and `bounds` are
   * not read: tiles outside them are requested and answer 404 (drawn as nothing).
   */
  protected async loadTileJson(tileJsonUrl: string): Promise<void> {
    const response = await this.fetch(tileJsonUrl, this.fetchOptions ?? {})

    if (!response.ok) throw new Error(`RasterTileSource: the TileJSON at ${tileJsonUrl} answered ${response.status}; check the URL.`)

    const info = readTileJson(await response.json(), tileJsonUrl)

    this.imageSource.url = info.url
    if (!this.levelsGiven && info.levels !== undefined) this.imageSource.levels = info.levels

    this.onTileJson?.(info)
  }

  // 3DTilesRenderer calls this when it starts waiting for a terrain tile's texture (in its priority order,
  // visible tiles first), well after locking it at download start. Pinned to 0.5.x like `_init`.
  getTexture(range: NormalizedRange, level = upstream.calculateLevel.call(this, range)): Promise<Texture | null> | Texture | null {
    this.regionComposition?.prioritize([...range, level])

    return upstream.getTexture.call(this, range, level)
  }

  // Upstream throws when a tile is reported hidden without having been counted shown (`setRegionVisibleBalanced`).
  setRegionVisible(range: number[] | null, visible: boolean): void {
    setRegionVisibleBalanced(this, range, visible)
  }
}

/** Upstream `TiledImageOverlay` methods this class wraps. */
interface UpstreamInternals {
  _init(this: XYZImageryOverlay): Promise<void>
  calculateLevel(this: XYZImageryOverlay, range: NormalizedRange): number
  getTexture(this: XYZImageryOverlay, range: NormalizedRange, level: number): Promise<Texture | null> | Texture | null
}

const upstream = XYZTilesOverlay.prototype as unknown as UpstreamInternals
