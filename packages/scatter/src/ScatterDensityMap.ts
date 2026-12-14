import type { ScatterRegion } from './placement/seededBlocks.js'

/** Which part of a pixel holds the density. */
export type ScatterDensityChannel = 'luminance' | 'red' | 'green' | 'blue' | 'alpha'

/** Raster tiles (XYZ, Web Mercator) holding the density, read at one zoom level near the camera. */
export interface ScatterDensityTiles {
  /** URL template with `{z}`, `{x}` and `{y}` (or `{-y}` for rows counted from the south). */
  url: string
  /** The zoom level to read near the camera: the data's own resolution (land cover at 10 m is zoom 13 or 14). */
  zoom: number
  /**
   * The lowest zoom level to read for terrain tiles far away, which cover many tiles of `zoom`: they read a coarser level,
   * at most 16 tiles each. The server must serve the levels between. Default: 4 levels below `zoom`.
   */
  minimumZoom?: number
}

/** Longitudes and latitudes, in degrees. */
export interface ScatterDensityBounds {
  west: number
  south: number
  east: number
  north: number
}

/**
 * What a `ScatterDensityMap` reads: one image over bounds or raster tiles, and which channel or colours hold the density.
 */
export interface ScatterDensityMapOptions {
  /** One image in plate carrée (equirectangular) over `bounds`, north up. Pass this or `tiles`. */
  url?: string
  /** Where the `url` image lies. Default: the whole globe (-180, -90, 180, 90). */
  bounds?: ScatterDensityBounds
  /** Raster tiles at one zoom level. Pass this or `url`. */
  tiles?: ScatterDensityTiles
  /** Which part of each pixel holds the density, mapped from `lowValue` (none) to `highValue` (full). Default: `'luminance'`. */
  channel?: ScatterDensityChannel
  /** The channel's value, 0 to 1, that means no objects: lower is none too. Default: 0. */
  lowValue?: number
  /** The channel's value, 0 to 1, that means the full density: higher is full too. Default: 1. */
  highValue?: number
  /**
   * Classes by colour instead of a channel, for a land cover map: `{ '#006400': 1, '#ffbb22': 0.3 }` weighs each colour,
   * and every other colour is 0. Matched within `colorTolerance`.
   */
  colors?: Readonly<Record<string, number>>
  /** How far each of red, green and blue may be from a `colors` entry, out of 255. Default: 8. */
  colorTolerance?: number
  /** The weight where the map has no data: outside its bounds, or a tile that failed to load. Default: 0. */
  outsideWeight?: number
}

/** Decoded pixels, RGBA, row by row from the top. */
export interface ScatterPixels {
  width: number
  height: number
  data: Uint8ClampedArray
}

/** Loads one image's pixels. The default fetches it and decodes it with the browser. */
export type ScatterPixelLoader = (url: string, signal: AbortSignal) => Promise<ScatterPixels>

/** The most tiles one terrain tile reads; a coarser zoom is read beyond it (down to `minimumZoom`). */
export const SCATTER_DENSITY_TILES_PER_REGION = 16
/** Tiles kept decoded for the terrain tiles that come next. */
const TILE_CACHE_SIZE = 96
const MERCATOR_LATITUDE_LIMIT_RADIANS = (85.0511287798 * Math.PI) / 180
/** How long a failed image is left out before it is asked again, in milliseconds. */
const RETRY_MILLISECONDS = 30_000

/** A pixel's colour channel, or its luminance, out of 255. */
const channelValue = (channel: Exclude<ScatterDensityChannel, 'alpha'>, red: number, green: number, blue: number): number => {
  if (channel === 'luminance') return 0.2126 * red + 0.7152 * green + 0.0722 * blue

  return channel === 'red' ? red : channel === 'green' ? green : blue
}

/** `tiles.minimumZoom`, or 4 levels below `tiles.zoom`. */
const defaultMinimumZoom = (tiles: ScatterDensityTiles): number => {
  return tiles.minimumZoom ?? Math.max(0, tiles.zoom - 4)
}

/**
 * Checks the options, throwing an error that states the fix.
 * @example
 * import { validateScatterDensityMapOptions } from '@earthkit/scatter'
 *
 * // Throws an error stating the fix when the options are wrong.
 * validateScatterDensityMapOptions({ tiles: { url: 'https://example.com/landcover/{z}/{x}/{y}.png', zoom: 13 }, colors: { '#006400': 1 } })
 */
export const validateScatterDensityMapOptions = (options: ScatterDensityMapOptions): void => {
  validateSource(options)
  if (options.tiles !== undefined) validateTiles(options.tiles)

  validateValues(options)
}

/** Checks `url`, `tiles` and `bounds`: one image over bounds, or tiles, not both. */
const validateSource = ({ url, tiles, bounds }: ScatterDensityMapOptions): void => {
  if ((url === undefined) === (tiles === undefined)) {
    throw new Error('ScatterDensityMap: pass either `url` (one image over `bounds`) or `tiles` (a URL template and a zoom), not both or neither.')
  }

  if (url !== undefined && (typeof url !== 'string' || url.length === 0)) {
    throw new Error('ScatterDensityMap: `url` must be a non-empty URL of a plate carrée image.')
  }

  if (
    bounds !== undefined &&
    !(bounds.west < bounds.east && bounds.south < bounds.north && bounds.south >= -90 && bounds.north <= 90 && bounds.west >= -180 && bounds.east <= 180)
  ) {
    throw new Error(
      `ScatterDensityMap: \`bounds\` must have west < east and south < north, longitudes within ±180 and latitudes within ±90 (degrees), got ${JSON.stringify(bounds)}; split an image that crosses the antimeridian in two maps.`,
    )
  }
}

const validateTiles = (tiles: ScatterDensityTiles): void => {
  if (typeof tiles.url !== 'string' || !tiles.url.includes('{z}') || !tiles.url.includes('{x}') || !(tiles.url.includes('{y}') || tiles.url.includes('{-y}'))) {
    throw new Error(
      'ScatterDensityMap: `tiles.url` must be a template with {z}, {x} and {y} (or {-y}), such as "<your tile server>/landcover/{z}/{x}/{y}.png".',
    )
  }

  if (!Number.isInteger(tiles.zoom) || tiles.zoom < 0 || tiles.zoom > 24) {
    throw new Error(`ScatterDensityMap: \`tiles.zoom\` must be an integer from 0 to 24, got ${String(tiles.zoom)}.`)
  }

  const minimumZoom = defaultMinimumZoom(tiles)

  if (!Number.isInteger(minimumZoom) || minimumZoom < 0 || minimumZoom > tiles.zoom) {
    throw new Error(`ScatterDensityMap: \`tiles.minimumZoom\` must be an integer from 0 to \`tiles.zoom\` (${tiles.zoom}), got ${String(tiles.minimumZoom)}.`)
  }
}

const isUnitInterval = (value: number): boolean => value >= 0 && value <= 1

/** Checks the class colours and their weights. */
const validateColors = (colors: Readonly<Record<string, number>>): void => {
  for (const [color, weight] of Object.entries(colors)) {
    if (parseColor(color) === null) throw new Error(`ScatterDensityMap: \`colors\` keys must be hex colours such as '#006400', got '${color}'.`)

    if (!isUnitInterval(weight)) throw new Error(`ScatterDensityMap: the weight of '${color}' in \`colors\` must be from 0 to 1, got ${String(weight)}.`)
  }
}

/** Checks how pixels turn into weights: the channel and its range, or the class colours, and the weight outside. */
const validateValues = (options: ScatterDensityMapOptions): void => {
  const { channel = 'luminance', lowValue = 0, highValue = 1, colors, colorTolerance = 8, outsideWeight = 0 } = options

  if (!['luminance', 'red', 'green', 'blue', 'alpha'].includes(channel)) {
    throw new Error(`ScatterDensityMap: \`channel\` must be 'luminance', 'red', 'green', 'blue' or 'alpha', got ${String(channel)}.`)
  }

  if (!(isUnitInterval(lowValue) && isUnitInterval(highValue)) || lowValue === highValue) {
    throw new Error(`ScatterDensityMap: \`lowValue\` and \`highValue\` must be different values from 0 to 1, got ${String(lowValue)} and ${String(highValue)}.`)
  }

  validateColors(colors ?? {})

  if (!(colorTolerance >= 0 && colorTolerance <= 255)) {
    throw new Error(`ScatterDensityMap: \`colorTolerance\` must be from 0 to 255, got ${String(colorTolerance)}.`)
  }

  if (!isUnitInterval(outsideWeight)) throw new Error(`ScatterDensityMap: \`outsideWeight\` must be from 0 to 1, got ${String(outsideWeight)}.`)
}

/**
 * A '#rgb' or '#rrggbb' colour as [red, green, blue] out of 255, or null.
 * @example
 * import { parseColor } from '@earthkit/scatter'
 *
 * const [red, green, blue] = parseColor('#006400') ?? [0, 0, 0] // [0, 100, 0]
 */
export const parseColor = (color: string): [number, number, number] | null => {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())

  if (match === null) return null

  const hex = match[1]!.length === 3 ? [...match[1]!].map(digit => digit + digit).join('') : match[1]!

  return [Number.parseInt(hex.slice(0, 2), 16), Number.parseInt(hex.slice(2, 4), 16), Number.parseInt(hex.slice(4, 6), 16)]
}

/**
 * The Web Mercator x and y, 0 to 1 from the west and the top, of a longitude and latitude in radians.
 * @example
 * import { mercatorFromGeographic } from '@earthkit/scatter'
 *
 * const [x, y] = mercatorFromGeographic((10 * Math.PI) / 180, (50 * Math.PI) / 180)
 */
export const mercatorFromGeographic = (longitudeRadians: number, latitudeRadians: number): [number, number] => {
  const latitude = Math.max(-MERCATOR_LATITUDE_LIMIT_RADIANS, Math.min(MERCATOR_LATITUDE_LIMIT_RADIANS, latitudeRadians))

  return [longitudeRadians / (2 * Math.PI) + 0.5, 0.5 - Math.log(Math.tan(Math.PI / 4 + latitude / 2)) / (2 * Math.PI)]
}

/**
 * The zoom to read a region at: `zoom`, or coarser until it covers at most `SCATTER_DENSITY_TILES_PER_REGION`
 * tiles, not below `minimumZoom`.
 * @example
 * import { zoomForRegion } from '@earthkit/scatter'
 *
 * const degrees = Math.PI / 180
 * // A region a few degrees wide reads a coarser zoom than 13, so it covers at most 16 tiles.
 * const zoom = zoomForRegion([10 * degrees, 50 * degrees, 12 * degrees, 52 * degrees], 13, 9)
 */
export const zoomForRegion = (region: ScatterRegion, zoom: number, minimumZoom: number): number => {
  const [left, bottom] = mercatorFromGeographic(region[0], region[1])
  const [right, top] = mercatorFromGeographic(region[2], region[3])

  for (let level = zoom; level > minimumZoom; level--) {
    const scale = 2 ** level
    const columns = Math.floor(right * scale - 1e-9) - Math.floor(left * scale) + 1
    const rows = Math.floor(bottom * scale - 1e-9) - Math.floor(top * scale) + 1

    if (columns * rows <= SCATTER_DENSITY_TILES_PER_REGION) return level
  }

  return minimumZoom
}

/**
 * Where objects may stand, from the app's data, for a `Scatter`: one image over bounds, or raster tiles (land cover, a
 * forest mask) read near the camera. Each terrain tile asks it for a grid of weights over its region, which multiply
 * the scatter's `density` in place of its procedural patches. Fetches only the URLs given, when a terrain tile needs
 * them; `<ScatterDensitySource>` makes one in React. Images from another origin need CORS headers.
 * @example
 * import { Scatter, ScatterDensityMap } from '@earthkit/scatter'
 * import { ConeGeometry } from 'three'
 *
 * const forest = new ScatterDensityMap({
 *   tiles: { url: 'https://example.com/landcover/{z}/{x}/{y}.png', zoom: 13 },
 *   colors: { '#006400': 1, '#ffbb22': 0.3 },
 * })
 * const trees = new Scatter({ geometry: new ConeGeometry(2, 8, 6).translate(0, 4, 0), densityMap: forest })
 * earth.addPlugin(trees)
 */
export class ScatterDensityMap {
  readonly options: Readonly<ScatterDensityMapOptions>
  protected readonly loadPixels: ScatterPixelLoader
  protected readonly abort = new AbortController()
  protected image: Promise<ScatterPixels | null> | null = null
  /** Decoded tiles by `z/x/y`, least recently used first; null where a tile failed. */
  protected readonly tiles = new Map<string, Promise<ScatterPixels | null>>()
  protected readonly colorEntries: [number, number, number, number][]
  protected warned = false
  protected disposed = false

  constructor(options: ScatterDensityMapOptions, loadPixels: ScatterPixelLoader = fetchPixels) {
    validateScatterDensityMapOptions(options)
    this.options = { ...options }
    this.loadPixels = loadPixels
    this.colorEntries = Object.entries(options.colors ?? {}).map(([color, weight]) => [...parseColor(color)!, weight])
  }

  /**
   * The weights over a region (radians: west, south, east, north) on a `size` × `size` grid at cell centres, rows from
   * the south and columns from the west, 0 to 1.
   */
  sample(region: readonly [number, number, number, number], size: number): Promise<Float32Array> {
    if (this.disposed) {
      return Promise.reject(new Error('ScatterDensityMap: sample() after dispose(); call scatter.setDensityMap(null) before densityMap.dispose().'))
    }

    return this.options.url === undefined ? this.sampleTiles(region, size) : this.sampleImage(this.options.url, region, size)
  }

  /** The weights from the one image over `bounds`. */
  protected async sampleImage(url: string, region: readonly [number, number, number, number], size: number): Promise<Float32Array> {
    const [west, south, east, north] = region
    const grid = new Float32Array(size * size)
    const outside = this.options.outsideWeight ?? 0
    const image = await (this.image ??= this.load(url, () => (this.image = null)))
    const bounds = this.options.bounds ?? { west: -180, south: -90, east: 180, north: 90 }
    const toRadians = Math.PI / 180
    const westRadians = bounds.west * toRadians
    const widthRadians = (bounds.east - bounds.west) * toRadians
    const northRadians = bounds.north * toRadians
    const heightRadians = (bounds.north - bounds.south) * toRadians

    for (let row = 0; row < size; row++) {
      const latitude = south + ((row + 0.5) / size) * (north - south)
      const down = (northRadians - latitude) / heightRadians

      for (let column = 0; column < size; column++) {
        const longitude = west + ((column + 0.5) / size) * (east - west)
        const across = (longitude - westRadians) / widthRadians

        grid[row * size + column] = image === null || across < 0 || across >= 1 || down < 0 || down >= 1 ? outside : this.weightAt(image, across, down)
      }
    }

    return grid
  }

  /** The weights from the raster tiles, at the zoom the region reads. */
  protected async sampleTiles(region: readonly [number, number, number, number], size: number): Promise<Float32Array> {
    const [west, south, east, north] = region
    const tiles = this.options.tiles!
    const level = zoomForRegion(region, tiles.zoom, defaultMinimumZoom(tiles))
    const scale = 2 ** level
    // The tile each sample falls in, loaded once each.
    const keys = new Array<string>(size * size)
    const needed = new Map<string, Promise<ScatterPixels | null>>()
    const positions = new Float64Array(size * size * 2)

    for (let row = 0; row < size; row++) {
      const latitude = south + ((row + 0.5) / size) * (north - south)

      // Web Mercator stops short of the poles: no data there.
      if (Math.abs(latitude) > MERCATOR_LATITUDE_LIMIT_RADIANS) continue

      for (let column = 0; column < size; column++) {
        const [x, y] = mercatorFromGeographic(west + ((column + 0.5) / size) * (east - west), latitude)
        const tileX = Math.min(scale - 1, Math.max(0, Math.floor(x * scale)))
        const tileY = Math.min(scale - 1, Math.max(0, Math.floor(y * scale)))
        const key = `${level}/${tileX}/${tileY}`
        const index = row * size + column

        keys[index] = key
        positions[index * 2] = x * scale - tileX
        positions[index * 2 + 1] = y * scale - tileY
        if (!needed.has(key)) needed.set(key, this.tile(tiles.url, level, tileX, tileY))
      }
    }

    const loaded = new Map<string, ScatterPixels | null>()

    await Promise.all([...needed].map(async ([key, pixels]) => loaded.set(key, await pixels)))

    return this.tileWeights(keys, positions, loaded)
  }

  /** Each sample's weight in the tile it falls in (the outside weight where it has none). */
  protected tileWeights(keys: readonly (string | undefined)[], positions: Float64Array, loaded: ReadonlyMap<string, ScatterPixels | null>): Float32Array {
    const grid = new Float32Array(keys.length)
    const outside = this.options.outsideWeight ?? 0

    for (let index = 0; index < keys.length; index++) {
      const key = keys[index]
      const pixels = key === undefined ? null : (loaded.get(key) ?? null)

      grid[index] = pixels === null ? outside : this.weightAt(pixels, positions[index * 2]!, positions[index * 2 + 1]!)
    }

    return grid
  }

  /** Cancels the fetches still running and drops the decoded pixels. */
  dispose(): void {
    this.disposed = true
    this.abort.abort()
    this.tiles.clear()
    this.image = null
  }

  /** The weight of the pixel at `across`, `down` (0 to 1 from the left and the top). */
  protected weightAt(pixels: ScatterPixels, across: number, down: number): number {
    const x = Math.min(pixels.width - 1, Math.max(0, Math.floor(across * pixels.width)))
    const y = Math.min(pixels.height - 1, Math.max(0, Math.floor(down * pixels.height)))
    const at = (y * pixels.width + x) * 4
    const { data } = pixels
    const red = data[at]!
    const green = data[at + 1]!
    const blue = data[at + 2]!
    const alpha = data[at + 3]! / 255

    // A transparent pixel is no class.
    if (this.colorEntries.length > 0) return alpha === 0 ? 0 : this.classWeight(red, green, blue)

    const { channel = 'luminance', lowValue = 0, highValue = 1 } = this.options
    // Colour channels are read as composited over black: a transparent overlay counts by its opacity.
    const value = channel === 'alpha' ? alpha : (channelValue(channel, red, green, blue) / 255) * alpha

    return Math.min(1, Math.max(0, (value - lowValue) / (highValue - lowValue)))
  }

  /** The weight of the first class colour within the tolerance of a pixel's, or 0. */
  protected classWeight(red: number, green: number, blue: number): number {
    const tolerance = this.options.colorTolerance ?? 8

    for (const [classRed, classGreen, classBlue, weight] of this.colorEntries) {
      if (Math.abs(red - classRed) <= tolerance && Math.abs(green - classGreen) <= tolerance && Math.abs(blue - classBlue) <= tolerance) return weight
    }

    return 0
  }

  protected tile(template: string, zoom: number, x: number, y: number): Promise<ScatterPixels | null> {
    const rows = 2 ** zoom
    const key = `${zoom}/${x}/${y}`
    let pixels = this.tiles.get(key)

    if (pixels !== undefined) {
      // Most recently used last.
      this.tiles.delete(key)
      this.tiles.set(key, pixels)

      return pixels
    }

    const url = template
      .replaceAll('{z}', String(zoom))
      .replaceAll('{x}', String(x))
      .replaceAll('{-y}', String(rows - 1 - y))
      .replaceAll('{y}', String(y))

    pixels = this.load(url, () => {
      if (this.tiles.get(key) === failed) this.tiles.delete(key)
    })
    const failed = pixels

    this.tiles.set(key, pixels)
    while (this.tiles.size > TILE_CACHE_SIZE) this.tiles.delete(this.tiles.keys().next().value!)

    return pixels
  }

  /**
   * Loads an image's pixels, or null when it fails (warning once per map): `forget` then drops the failure after a
   * while, so the image is asked again.
   */
  protected load(url: string, forget: () => void): Promise<ScatterPixels | null> {
    return this.loadPixels(url, this.abort.signal).catch((error: unknown) => {
      if (this.disposed) return null

      if (!this.warned) {
        this.warned = true
        console.warn(
          `${error instanceof Error ? error.message : String(error)} Where it has no data the density map weighs outsideWeight (${this.options.outsideWeight ?? 0}); it tries again in ${RETRY_MILLISECONDS / 1000} s.`,
        )
      }

      setTimeout(forget, RETRY_MILLISECONDS)

      return null
    })
  }
}

/**
 * Fetches an image and decodes its pixels with the browser.
 * @example
 * import { ScatterDensityMap, fetchPixels } from '@earthkit/scatter'
 *
 * // The default loader; wrap it to add headers or a cache.
 * const map = new ScatterDensityMap({ url: 'https://example.com/forest.png' }, (url, signal) => fetchPixels(url, signal))
 */
export const fetchPixels = async (url: string, signal: AbortSignal): Promise<ScatterPixels> => {
  const response = await fetch(url, { signal }).catch((error: unknown) => {
    throw new Error(`ScatterDensityMap: could not fetch ${url} (${String(error)}); check the URL and that the server sends CORS headers.`)
  })

  if (!response.ok) throw new Error(`ScatterDensityMap: ${url} answered ${response.status}; check the URL.`)

  const blob = await response.blob()
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }).catch(() => {
    throw new Error(
      `ScatterDensityMap: ${url} is not an image the browser can decode (${blob.type || 'no type'}); point it at a PNG or WebP (JPEG blurs class colours).`,
    )
  })
  const canvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(bitmap.width, bitmap.height)
      : Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height })
  // Kept on the CPU: the pixels are read once, where a GPU canvas would read them back from the GPU, a frame's stall.
  const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null

  if (context === null) throw new Error('ScatterDensityMap: this browser gives no 2D canvas to read the image in.')

  context.drawImage(bitmap, 0, 0)
  bitmap.close()
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)

  return { data, width, height }
}
