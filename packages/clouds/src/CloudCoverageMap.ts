import { DataTexture, LinearFilter, NoColorSpace, RepeatWrapping, ClampToEdgeWrapping, type Texture, type Vector3 } from 'three'

/** Which part of a pixel holds the cloud cover. */
export type CloudCoverageChannel = 'luminance' | 'red' | 'green' | 'blue' | 'alpha'

/** What a `CloudCoverageMap` reads: one global image (`url`) or tiles at one zoom level (`tiles`), and which channel holds the cover. */
export interface CloudCoverageMapOptions {
  /**
   * One image of the whole globe in plate carrée (equirectangular): longitude -180° to 180° left to right, latitude 90°
   * to -90° top to bottom, twice as wide as high. Pass this or `tiles`.
   */
  url?: string
  /** Tiles at one zoom level, stitched into a global map once. Pass this or `url`. */
  tiles?: CloudCoverageTiles
  /** Which part of each pixel holds the cover. Default: `'luminance'` (white cloud on dark ground). */
  channel?: CloudCoverageChannel
  /** The channel's value, 0 to 1, that means clear sky: darker is clear too. Default: 0. */
  clearValue?: number
  /** The channel's value, 0 to 1, that means overcast: brighter is overcast too. Default: 1. */
  overcastValue?: number
  /** Width of the map's texture in pixels, even (its height is half): the image or tiles are scaled to it. Default: 2048. */
  widthPixels?: number
}

/** Tiles at one zoom level that make a global cloud cover map. */
export interface CloudCoverageTiles {
  /** URL template with `{z}`, `{x}` and `{y}` (or `{-y}` for rows counted from the south). */
  url: string
  /** The zoom level to read: 2 or 3 is enough for a global map (8 to 32 tiles in Web Mercator). */
  zoom: number
  /**
   * Tiling projection. `'EPSG:3857'` (Web Mercator, 2^z × 2^z tiles, up to ±85.05°: the poles stay clear) or
   * `'EPSG:4326'` (geographic, 2^(z+1) × 2^z tiles, as NASA GIBS serves). Default: `'EPSG:3857'`.
   */
  projection?: 'EPSG:3857' | 'EPSG:4326'
}

/** Most tiles a coverage map fetches: zoom 4 in Web Mercator, zoom 3 in geographic tiling. */
export const CLOUD_COVERAGE_MAXIMUM_TILES = 256
/** The latitude Web Mercator tiles reach, degrees. */
const MERCATOR_LATITUDE_LIMIT_DEGREES = 85.0511287798

/**
 * Checks the options, throwing an error that states the fix.
 *
 * @example
 * import { validateCloudCoverageMapOptions } from '@earthkit/clouds'
 *
 * validateCloudCoverageMapOptions({ url: 'https://example.com/cloud-cover.png', widthPixels: 4096 })
 */
export const validateCloudCoverageMapOptions = (options: CloudCoverageMapOptions): void => {
  const { url, tiles, channel = 'luminance', clearValue = 0, overcastValue = 1, widthPixels = 2048 } = options

  if ((url === undefined) === (tiles === undefined)) {
    throw new Error('CloudCoverageMap: pass either `url` (one global image) or `tiles` (a URL template and a zoom), not both or neither.')
  }

  if (url !== undefined && (typeof url !== 'string' || url.length === 0)) {
    throw new Error('CloudCoverageMap: `url` must be a non-empty URL of a global plate carrée image.')
  }

  if (tiles !== undefined) validateTiles(tiles)

  validateValues(channel, clearValue, overcastValue)

  if (!Number.isInteger(widthPixels) || widthPixels % 2 !== 0 || widthPixels < 64 || widthPixels > 8192) {
    throw new Error(
      `CloudCoverageMap: \`widthPixels\` must be an even integer from 64 to 8192 (4096 is the safe limit on older phones), got ${String(widthPixels)}.`,
    )
  }
}

/** Throws, stating the fix, on a tile template, projection or zoom it cannot load. */
const validateTiles = (tiles: NonNullable<CloudCoverageMapOptions['tiles']>): void => {
  if (typeof tiles.url !== 'string' || !tiles.url.includes('{z}') || !tiles.url.includes('{x}') || !(tiles.url.includes('{y}') || tiles.url.includes('{-y}'))) {
    throw new Error('CloudCoverageMap: `tiles.url` must be a template with {z}, {x} and {y} (or {-y}), such as "<your tile server>/clouds/{z}/{x}/{y}.png".')
  }

  const projection = tiles.projection ?? 'EPSG:3857'

  if (projection !== 'EPSG:3857' && projection !== 'EPSG:4326') {
    throw new Error(`CloudCoverageMap: \`tiles.projection\` must be 'EPSG:3857' or 'EPSG:4326', got ${String(projection)}.`)
  }

  if (!Number.isInteger(tiles.zoom) || tiles.zoom < 0 || tileCount(tiles.zoom, projection) > CLOUD_COVERAGE_MAXIMUM_TILES) {
    throw new Error(
      `CloudCoverageMap: \`tiles.zoom\` must be an integer from 0 with at most ${CLOUD_COVERAGE_MAXIMUM_TILES} tiles (zoom 4 or less in EPSG:3857, 3 or less in EPSG:4326), got ${String(tiles.zoom)}.`,
    )
  }
}

/** Throws, stating the fix, on a channel it cannot read or on clear and overcast values it cannot map between. */
const validateValues = (channel: string, clearValue: number, overcastValue: number): void => {
  if (!['luminance', 'red', 'green', 'blue', 'alpha'].includes(channel)) {
    throw new Error(`CloudCoverageMap: \`channel\` must be 'luminance', 'red', 'green', 'blue' or 'alpha', got ${String(channel)}.`)
  }

  if (!(clearValue >= 0 && clearValue <= 1 && overcastValue >= 0 && overcastValue <= 1) || clearValue === overcastValue) {
    throw new Error(
      `CloudCoverageMap: \`clearValue\` and \`overcastValue\` must be different values from 0 to 1, got ${String(clearValue)} and ${String(overcastValue)}.`,
    )
  }
}

/**
 * How many tiles a zoom level holds in a tiling projection.
 *
 * @example
 * import { tileCount } from '@earthkit/clouds'
 *
 * const count = tileCount(2, 'EPSG:3857')
 */
export const tileCount = (zoom: number, projection: 'EPSG:3857' | 'EPSG:4326'): number => {
  return projection === 'EPSG:3857' ? 4 ** zoom : 2 * 4 ** zoom
}

/** A tile of a tiling: its zoom, its column from the west and its row from the north. */
export interface TileCoordinates {
  zoom: number
  x: number
  y: number
}

/**
 * A tile's URL from the template (`{-y}` counts rows from the south, so it needs `rows`, the tile rows at the zoom).
 *
 * @example
 * import { tileUrl } from '@earthkit/clouds'
 *
 * const url = tileUrl('https://example.com/clouds/{z}/{x}/{y}.png', { zoom: 2, x: 1, y: 0 }, 4)
 */
export const tileUrl = (template: string, { zoom, x, y }: TileCoordinates, rows: number): string => {
  return template
    .replaceAll('{z}', String(zoom))
    .replaceAll('{x}', String(x))
    .replaceAll('{-y}', String(rows - 1 - y))
    .replaceAll('{y}', String(y))
}

/**
 * The Web Mercator row coordinate, 0 at the top (85.05° N) to 1 at the bottom, of a latitude in degrees: where a plate
 * carrée row reads from a Mercator mosaic.
 *
 * @example
 * import { mercatorRowFromLatitude } from '@earthkit/clouds'
 *
 * const row = mercatorRowFromLatitude(0)
 */
export const mercatorRowFromLatitude = (latitudeDegrees: number): number => {
  const latitude = (Math.max(-MERCATOR_LATITUDE_LIMIT_DEGREES, Math.min(MERCATOR_LATITUDE_LIMIT_DEGREES, latitudeDegrees)) * Math.PI) / 180

  return 0.5 - Math.log(Math.tan(Math.PI / 4 + latitude / 2)) / (2 * Math.PI)
}

/**
 * The coverage, 0 to 1, a channel value means: `clearValue` and below clear, `overcastValue` and above overcast.
 *
 * @example
 * import { coverageFromValue } from '@earthkit/clouds'
 *
 * const coverage = coverageFromValue(0.5, 0.2, 0.8)
 */
export const coverageFromValue = (value: number, clearValue: number, overcastValue: number): number => {
  return Math.min(Math.max((value - clearValue) / (overcastValue - clearValue), 0), 1)
}

/**
 * Real cloud cover for `Clouds`, from the app's data: one global image, or tiles at one zoom level stitched into one
 * (Web Mercator rows resampled to latitude). It replaces the procedural weather (where it is cloudy and where clear);
 * the clouds' own noise still shapes single clouds in it, and the wind drifts it. Fetches only the URLs given, once,
 * when the clouds install it (`clouds.setCoverageMap(map)`); `<CloudCoverageSource>` does both in React.
 *
 * The texture holds the cover in its red channel, 0 to 1. Images from another origin need CORS headers.
 *
 * @example
 * import { CloudCoverageMap, Clouds } from '@earthkit/clouds'
 *
 * const clouds = new Clouds()
 * earth.addPlugin(clouds)
 * const map = new CloudCoverageMap({ url: 'https://example.com/cloud-cover.png' })
 * clouds.setCoverageMap(map)
 * map.load().then(() => console.log(map.coverageAt(48.85, 2.35)))
 */
export class CloudCoverageMap {
  readonly options: Readonly<CloudCoverageMapOptions>
  /** The stitched map, once `load` has settled; null before. */
  texture: Texture | null = null
  /** The cover on a coarser grid for `coverageAt`, 0 to 255, rows from north to south. */
  protected coverageSamples: Uint8Array | null = null
  protected coverageSampleWidth = 0
  protected coverageSampleHeight = 0
  protected loading: Promise<Texture> | null = null
  protected disposed = false
  /** Cancels the fetches still running when the map is disposed. */
  protected readonly abort = new AbortController()

  constructor(options: CloudCoverageMapOptions) {
    validateCloudCoverageMapOptions(options)
    this.options = { ...options }
  }

  /** Fetches and stitches the map (once; later calls return the same promise). Rejects with the URL that failed. */
  load(): Promise<Texture> {
    this.loading ??= this.build().then(texture => {
      if (this.disposed) {
        texture.dispose()

        throw new Error('CloudCoverageMap: disposed while loading.')
      }

      this.texture = texture

      return texture
    })

    return this.loading
  }

  /**
   * The map's cover at a place, 0 to 1, on the CPU (bilinear on a grid of `COVERAGE_SAMPLE_WIDTH` columns); null until
   * the map has loaded.
   */
  coverageAt(latitudeDegrees: number, longitudeDegrees: number): number | null {
    const samples = this.coverageSamples

    if (samples === null) return null

    const width = this.coverageSampleWidth
    const height = this.coverageSampleHeight
    const column = (((((longitudeDegrees + 180) / 360) % 1) + 1) % 1) * width - 0.5
    const row = Math.min(Math.max(((90 - latitudeDegrees) / 180) * height - 0.5, 0), height - 1)
    const left = Math.floor(column)
    const top = Math.floor(row)
    const across = column - left
    const down = row - top
    const at = (x: number, y: number): number => samples[Math.min(y, height - 1) * width + (((x % width) + width) % width)]!
    const upper = at(left, top) * (1 - across) + at(left + 1, top) * across
    const lower = at(left, top + 1) * (1 - across) + at(left + 1, top + 1) * across

    return (upper * (1 - down) + lower * down) / 255
  }

  /** Frees the texture. The map can not load again. */
  dispose(): void {
    this.disposed = true
    this.abort.abort()
    this.texture?.dispose()
    this.texture = null
    this.coverageSamples = null
  }

  protected async build(): Promise<Texture> {
    const { url, tiles, widthPixels = 2048 } = this.options
    // `widthPixels` wide whatever the source: a 21600 × 10800 global image would pass the GPU's texture size limit.
    const canvas = createCanvas(widthPixels, widthPixels / 2)

    if (url !== undefined) {
      const image = await fetchImage(url, this.abort.signal)

      context2D(canvas).drawImage(image, 0, 0, canvas.width, canvas.height)
      image.close()
    } else {
      await this.stitch(canvas, tiles!)
    }

    // One read of the canvas, converted in place and uploaded as data: no write back into the canvas, no second read.
    const pixels = context2D(canvas).getImageData(0, 0, canvas.width, canvas.height).data

    this.toCoverage(pixels, canvas.width, url === undefined && (tiles!.projection ?? 'EPSG:3857') === 'EPSG:3857')
    this.keepCoverageSamples(pixels, canvas.width, canvas.height)
    const texture = new DataTexture(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength), canvas.width, canvas.height)

    texture.colorSpace = NoColorSpace
    texture.wrapS = RepeatWrapping
    texture.wrapT = ClampToEdgeWrapping
    // No mipmaps: the longitude wraps at the antimeridian, where mip selection from derivatives would jump.
    texture.generateMipmaps = false
    texture.minFilter = LinearFilter
    texture.magFilter = LinearFilter
    texture.flipY = false
    texture.needsUpdate = true

    return texture
  }

  /** Draws the tiles into `canvas` in plate carrée. */
  protected async stitch(canvas: Canvas2D, tiles: CloudCoverageTiles): Promise<void> {
    const projection = tiles.projection ?? 'EPSG:3857'
    const columns = projection === 'EPSG:3857' ? 2 ** tiles.zoom : 2 ** (tiles.zoom + 1)
    const rows = 2 ** tiles.zoom
    const requests: Promise<{ x: number; y: number; image: ImageBitmap }>[] = []

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        requests.push(fetchImage(tileUrl(tiles.url, { zoom: tiles.zoom, x, y }, rows), this.abort.signal).then(image => ({ x, y, image })))
      }
    }

    const settled = await Promise.allSettled(requests)
    const loaded = settled.flatMap(result => (result.status === 'fulfilled' ? [result.value] : []))
    const failed = settled.find(result => result.status === 'rejected')

    if (failed !== undefined) {
      for (const { image } of loaded) image.close()

      throw failed.reason
    }

    const { width, height } = canvas
    const context = context2D(canvas)

    if (projection === 'EPSG:4326') {
      for (const { x, y, image } of loaded) {
        // Whole-pixel edges, so neighbouring tiles neither overlap nor leave a gap.
        const left = Math.round((x * width) / columns)
        const top = Math.round((y * height) / rows)

        context.drawImage(image, left, top, Math.round(((x + 1) * width) / columns) - left, Math.round(((y + 1) * height) / rows) - top)
        image.close()
      }

      return
    }

    // A Mercator mosaic, then each plate carrée row read from the Mercator row at its latitude.
    const mosaicHeight = Math.min(8192, height * 2)
    const mosaic = createCanvas(width, mosaicHeight)
    const mosaicContext = context2D(mosaic)

    for (const { x, y, image } of loaded) {
      const left = Math.round((x * width) / columns)
      const top = Math.round((y * mosaicHeight) / rows)

      mosaicContext.drawImage(image, left, top, Math.round(((x + 1) * width) / columns) - left, Math.round(((y + 1) * mosaicHeight) / rows) - top)
      image.close()
    }

    for (let row = 0; row < height; row++) {
      const latitude = 90 - ((row + 0.5) / height) * 180

      if (Math.abs(latitude) > MERCATOR_LATITUDE_LIMIT_DEGREES) continue

      const source = Math.min(mosaicHeight - 1, Math.floor(mercatorRowFromLatitude(latitude) * mosaicHeight))

      context.drawImage(mosaic as CanvasImageSource, 0, source, width, 1, 0, row, width, 1)
    }
  }

  /** Keeps the cover (the red byte of `pixels`, `width` × `height`) on a coarser grid, for `coverageAt`. */
  protected keepCoverageSamples(pixels: Uint8ClampedArray, imageWidth: number, imageHeight: number): void {
    const width = Math.min(COVERAGE_SAMPLE_WIDTH, imageWidth)
    const height = Math.max(1, Math.round((width * imageHeight) / imageWidth))
    const samples = new Uint8Array(width * height)

    for (let y = 0; y < height; y++) {
      const sourceRow = Math.min(imageHeight - 1, Math.floor(((y + 0.5) * imageHeight) / height))

      for (let x = 0; x < width; x++) {
        const sourceColumn = Math.min(imageWidth - 1, Math.floor(((x + 0.5) * imageWidth) / width))

        samples[y * width + x] = pixels[(sourceRow * imageWidth + sourceColumn) * 4]!
      }
    }

    this.coverageSamples = samples
    this.coverageSampleWidth = width
    this.coverageSampleHeight = height
  }

  /**
   * Replaces each pixel of `pixels` (RGBA, `width` wide) with its coverage, grey and opaque, from the chosen channel;
   * rows beyond Web Mercator's latitude limit are clear (no cover) with `clearBeyondMercator`. A table of the coverage curve and one
   * 32-bit write per pixel: about 2 million pixels at the default width.
   */
  protected toCoverage(pixels: Uint8ClampedArray, width: number, clearBeyondMercator: boolean): void {
    const { channel = 'luminance', clearValue = 0, overcastValue = 1 } = this.options
    // The opaque grey of each coverage byte, for one 32-bit write (RGBA bytes in memory: little-endian on every platform
    // the library runs on, and checked below).
    const grey = new Uint32Array(256)

    for (let level = 0; level < 256; level++) {
      grey[level] = LITTLE_ENDIAN ? (0xff000000 | (level << 16) | (level << 8) | level) >>> 0 : ((level << 24) | (level << 16) | (level << 8) | 0xff) >>> 0
    }

    // Coverage by value, one entry per step of the weighted channels times the opacity (255 × 255 of them): within half
    // a byte of the formula for any curve, however narrow the range between `clearValue` and `overcastValue`.
    const table = new Uint8Array(COVERAGE_TABLE_SIZE + 1)

    for (let index = 0; index <= COVERAGE_TABLE_SIZE; index++) {
      table[index] = Math.round(coverageFromValue(index / COVERAGE_TABLE_SIZE, clearValue, overcastValue) * 255)
    }

    const words = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.byteLength >> 2)
    const height = words.length / width
    // Colour channels are read as composited over black: white cloud on a transparent overlay counts by its opacity.
    const [red, green, blue] = CHANNEL_WEIGHTS[channel]
    const alphaOnly = channel === 'alpha'

    for (let row = 0; row < height; row++) {
      const start = row * width
      const end = start + width

      if (clearBeyondMercator && Math.abs(90 - ((row + 0.5) / height) * 180) > MERCATOR_LATITUDE_LIMIT_DEGREES) {
        words.fill(grey[0]!, start, end)
        continue
      }

      for (let byte = start * 4, pixel = start; pixel < end; pixel++, byte += 4) {
        const alpha = pixels[byte + 3]!
        const value = alphaOnly ? alpha * 255 : (red * pixels[byte]! + green * pixels[byte + 1]! + blue * pixels[byte + 2]!) * alpha

        words[pixel] = grey[table[Math.round(value)]!]!
      }
    }
  }
}

/** Steps of the coverage curve's table in `toCoverage`: a value is a channel (or the weighted channels) times the opacity. */
const COVERAGE_TABLE_SIZE = 255 * 255
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1

/** Columns of the grid `coverageAt` reads: about 80 km apart at the equator. */
const COVERAGE_SAMPLE_WIDTH = 512

/** Red, green and blue weights of each colour channel (luminance: Rec. 709). */
const CHANNEL_WEIGHTS: Readonly<Record<CloudCoverageChannel, readonly [number, number, number]>> = {
  luminance: [0.2126, 0.7152, 0.0722],
  red: [1, 0, 0],
  green: [0, 1, 0],
  blue: [0, 0, 1],
  alpha: [0, 0, 0],
}

type Canvas2D = HTMLCanvasElement | OffscreenCanvas

/** Clears the rows beyond Web Mercator's ±85.05°, which no tile covers, whatever the channel's mapping. */
const context2D = (canvas: Canvas2D): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D => {
  // Read back once (`build`): kept on the CPU, so the read does not wait for the GPU.
  const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null

  if (context === null) throw new Error('CloudCoverageMap: this browser gives no 2D canvas to stitch the map in.')

  return context
}

const createCanvas = (width: number, height: number): Canvas2D => {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height)

  const canvas = document.createElement('canvas')

  canvas.width = width
  canvas.height = height

  return canvas
}

const fetchImage = async (url: string, signal: AbortSignal): Promise<ImageBitmap> => {
  const response = await fetch(url, { signal }).catch((error: unknown) => {
    throw new Error(`CloudCoverageMap: could not fetch ${url} (${String(error)}); check the URL and that the server sends CORS headers.`)
  })

  if (!response.ok) throw new Error(`CloudCoverageMap: ${url} answered ${response.status}; check the URL.`)

  const blob = await response.blob()

  return createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }).catch(() => {
    throw new Error(`CloudCoverageMap: ${url} is not an image the browser can decode (${blob.type || 'no type'}); point it at a PNG, JPEG or WebP.`)
  })
}

/**
 * The cover over `position` (ECEF) as the shader reads the map: drifted by the wind since it loaded, at the geocentric
 * latitude, shifted by the `coverage` setting; `coverage` itself until the map has loaded.
 *
 * @internal
 */
export const mappedCoverage = (map: CloudCoverageMap, position: Vector3, driftRadians: number, coverage: number): number => {
  const longitudeDegrees = ((Math.atan2(position.y, position.x) - driftRadians) * 180) / Math.PI
  const latitudeDegrees = (Math.asin(position.z / position.length()) * 180) / Math.PI
  const mapped = map.coverageAt(latitudeDegrees, longitudeDegrees)

  return mapped === null ? coverage : Math.min(Math.max(mapped + (coverage - 0.5) * 2, 0), 1)
}
