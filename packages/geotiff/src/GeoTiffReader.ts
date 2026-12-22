import { fromBlob, fromUrl, type GeoTIFF, type GeoTIFFImage } from 'geotiff'

import { applyMask, colorizePixels, opaqueColors, paletteRamp, resolveValueRange, type RawPixels } from './colorizePixels.js'
import type { GeoTiffHeader, GeoTiffLocation, GeoTiffStyle, PixelTransform } from './readerMessages.js'
import { samplePixels, type PixelWindow } from './samplePixels.js'
import type { TilePlan } from './tilePlan.js'

/** Width and height of the pictures made, in pixels. */
export const TILE_SIZE_PIXELS = 256

const USER_DEFINED_CODE = 32767
const PIXEL_IS_POINT = 2
/** Bits of the TIFF `NewSubfileType` tag. */
const MASK_IMAGE = 4
const PHOTOMETRIC_WHITE_IS_ZERO = 0
const PHOTOMETRIC_PALETTE = 3
/** CMYK, YCbCr and CIELab, which geotiff.js turns into RGB. */
const CONVERTED_PHOTOMETRICS = new Set([5, 6, 8])
const ALPHA_SAMPLES = new Set([1, 2])
const UNSIGNED_INTEGER = 1
/** A smaller image is good enough until its pixels are this much larger than the tile's. */
const OVERVIEW_TOLERANCE = 1.2
/** The file is downloaded in blocks of this size, the last ones kept: neighbouring tiles share them. */
const BLOCK_BYTES = 65_536
const CACHED_BLOCKS = 256
/** Decoded tiles of the file kept: each covers several of the map's. */
const CACHED_DECODED_TILES = 32
/** Pixels read for one tile at most: more only happens in a file without overviews, seen from afar. */
const MAXIMUM_WINDOW_PIXELS = 4096 * 4096

/** One size of the file's picture, with its transparency mask when it has one. */
interface PyramidLevel {
  image: GeoTIFFImage
  mask: GeoTIFFImage | null
  /** Pixels of the full-size image per pixel of this one. */
  factor: number
}

/** Part of an image, in its pixels. */
type ImageWindow = [left: number, top: number, right: number, bottom: number]

const readTransform = (image: GeoTIFFImage): PixelTransform => {
  const directory = image.getFileDirectory()
  const matrix = directory.getValue('ModelTransformation') as number[] | undefined
  const tiePoint = directory.getValue('ModelTiepoint') as number[] | undefined
  const scale = directory.getValue('ModelPixelScale') as number[] | undefined
  let transform: PixelTransform

  if (matrix !== undefined) transform = [matrix[0]!, matrix[1]!, matrix[3]!, matrix[4]!, matrix[5]!, matrix[7]!]
  else if (tiePoint !== undefined && scale !== undefined) {
    const [column = 0, row = 0, , x = 0, y = 0] = tiePoint

    transform = [scale[0]!, 0, x - column * scale[0]!, 0, -scale[1]!, y + row * scale[1]!]
  } else throw new Error('it has no georeference (no tie point and pixel scale, nor transformation): add one with `gdal_translate -a_srs … -a_ullr …`.')

  if (image.getGeoKeys()?.GTRasterTypeGeoKey !== PIXEL_IS_POINT) return transform

  // Its coordinates are those of the pixels' centres.
  const [xPerColumn, xPerRow, originX, yPerColumn, yPerRow, originY] = transform

  return [xPerColumn, xPerRow, originX - (xPerColumn + xPerRow) / 2, yPerColumn, yPerRow, originY - (yPerColumn + yPerRow) / 2]
}

type DecodedTile = ReturnType<GeoTIFFImage['getTileOrStrip']>

/** Keeps the file's last decoded tiles, whichever of its images they are from. */
const cacheDecodedTiles = (images: readonly GeoTIFFImage[]): void => {
  const decoded = new Map<string, DecodedTile>()

  for (const [index, image] of images.entries()) {
    const decode = image.getTileOrStrip.bind(image)

    // Without the caller's signal: another tile may wait for the same one.
    image.getTileOrStrip = (x, y, sample, decoder) => {
      const key = `${index}/${x}/${y}/${sample}`
      const known = decoded.get(key)
      const tile = known ?? decode(x, y, sample, decoder)

      decoded.delete(key)
      decoded.set(key, tile)
      if (known === undefined) tile.catch(() => decoded.delete(key))

      if (decoded.size > CACHED_DECODED_TILES) decoded.delete(decoded.keys().next().value!)

      return tile
    }
  }
}

const readCode = (image: GeoTIFFImage): number | null => {
  const keys = image.getGeoKeys()
  const code = (keys?.ProjectedCSTypeGeoKey ?? keys?.GeographicTypeGeoKey) as number | undefined

  return code === undefined || code === USER_DEFINED_CODE ? null : code
}

/**
 * Reads tiles of a GeoTIFF: the overview that fits, its window, its colours, then the pixels on the tile's grid.
 *
 * @internal
 */
export class GeoTiffReader {
  protected constructor(
    readonly header: GeoTiffHeader,
    protected readonly pyramid: readonly PyramidLevel[],
    protected readonly style: GeoTiffStyle,
    protected readonly palette: Uint8Array | null,
  ) {}

  static async open(location: GeoTiffLocation, style: GeoTiffStyle): Promise<GeoTiffReader> {
    // geotiff.js reads the two block options, which its types leave out.
    const remote = { headers: { ...location.requestHeaders }, blockSize: BLOCK_BYTES, cacheSize: CACHED_BLOCKS }
    const tiff = location.data === undefined ? await fromUrl(location.url!, remote) : await fromBlob(location.data)
    const pyramid = await GeoTiffReader.readPyramid(tiff)
    const { image } = pyramid[0]!
    const directory = image.getFileDirectory()
    const isPalette = directory.getValue('PhotometricInterpretation') === PHOTOMETRIC_PALETTE
    const header = { width: image.getWidth(), height: image.getHeight(), transform: readTransform(image), code: readCode(image) }
    const missingBand = style.bands.find(band => band >= image.getSamplesPerPixel())

    if (missingBand !== undefined) throw new Error(`it has ${image.getSamplesPerPixel()} bands, so \`bands\` (counted from 0) cannot hold ${missingBand}.`)

    const reader = new GeoTiffReader(header, pyramid, style, isPalette ? paletteRamp((await directory.loadValue('ColorMap')) as ArrayLike<number>) : null)

    // Now, not at the first tile: a range the app must give is an error about the file.
    if (!reader.isConverted(image)) reader.valueRangeOf(image)

    return reader
  }

  /** The tile's RGBA bytes, southern row first, or null when the file has nothing there. */
  async readTile(plan: TilePlan, signal?: AbortSignal): Promise<Uint8ClampedArray<ArrayBuffer> | null> {
    const extent = this.fullSizeExtent(plan)

    if (extent === null) return null

    const level = this.levelFor(extent.pixelsPerTilePixel)
    const { image, mask } = level
    const scaleX = image.getWidth() / this.header.width
    const scaleY = image.getHeight() / this.header.height
    // One pixel more on each side, which linear sampling reads.
    const left = Math.max(Math.floor(extent.west * scaleX) - 1, 0)
    const top = Math.max(Math.floor(extent.north * scaleY) - 1, 0)
    const right = Math.min(Math.ceil(extent.east * scaleX) + 1, image.getWidth())
    const bottom = Math.min(Math.ceil(extent.south * scaleY) + 1, image.getHeight())

    if ((right - left) * (bottom - top) > MAXIMUM_WINDOW_PIXELS) {
      throw new Error('it has no overview small enough for this view: add them with `gdaladdo`, or write the file as a COG (`gdal_translate -of COG`).')
    }

    const colors = await this.readColors(image, [left, top, right, bottom], signal)

    if (mask !== null) {
      applyMask(colors, await mask.readRasters({ window: [left, top, right, bottom], samples: [0], interleave: true, ...(signal && { signal }) }))
    }

    const window: PixelWindow = {
      colors,
      left,
      top,
      width: right - left,
      height: bottom - top,
      imageWidth: image.getWidth(),
      imageHeight: image.getHeight(),
      scaleX,
      scaleY,
      resampling: this.style.resampling,
    }

    return samplePixels(window, plan, TILE_SIZE_PIXELS)
  }

  protected static async readPyramid(tiff: GeoTIFF): Promise<PyramidLevel[]> {
    const count = await tiff.getImageCount()
    const images = await Promise.all(Array.from({ length: count }, (_unused, index) => tiff.getImage(index)))

    cacheDecodedTiles(images)
    const isMask = (image: GeoTIFFImage): boolean => (((image.getFileDirectory().getValue('NewSubfileType') as number | undefined) ?? 0) & MASK_IMAGE) !== 0
    const masks = new Map(images.filter(image => isMask(image)).map(image => [image.getWidth(), image]))
    const full = images[0]!

    return images
      .filter(image => !isMask(image))
      .map(image => ({ image, mask: masks.get(image.getWidth()) ?? null, factor: full.getWidth() / image.getWidth() }))
      .sort((one, other) => one.factor - other.factor)
  }

  /** The part of the full-size image under the tile, and how many of its pixels one of the tile's covers. */
  protected fullSizeExtent({ gridSize, positions }: TilePlan): { west: number; north: number; east: number; south: number; pixelsPerTilePixel: number } | null {
    const { width, height } = this.header
    const extent = { west: width, north: height, east: 0, south: 0, pixelsPerTilePixel: Infinity }
    const cellPixels = (TILE_SIZE_PIXELS / (gridSize - 1)) * Math.SQRT2

    for (let row = 0; row < gridSize - 1; row++) {
      for (let column = 0; column < gridSize - 1; column++) {
        const corners = [row * gridSize + column, row * gridSize + column + 1, (row + 1) * gridSize + column, (row + 1) * gridSize + column + 1]
        const xs = corners.map(corner => positions[corner * 2]!)
        const ys = corners.map(corner => positions[corner * 2 + 1]!)
        const [west, east, north, south] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]

        // Written so that NaN, a point the projection does not reach, is left out.
        if (!(west < width && east > 0 && north < height && south > 0)) continue

        extent.west = Math.min(extent.west, Math.max(west, 0))
        extent.east = Math.max(extent.east, Math.min(east, width))
        extent.north = Math.min(extent.north, Math.max(north, 0))
        extent.south = Math.max(extent.south, Math.min(south, height))
        extent.pixelsPerTilePixel = Math.min(extent.pixelsPerTilePixel, Math.hypot(xs[3]! - xs[0]!, ys[3]! - ys[0]!) / cellPixels)
      }
    }

    return extent.pixelsPerTilePixel === Infinity ? null : extent
  }

  /** The smallest image whose pixels are not much larger than the tile's. */
  protected levelFor(pixelsPerTilePixel: number): PyramidLevel {
    return this.pyramid.findLast(({ factor }) => factor <= pixelsPerTilePixel * OVERVIEW_TOLERANCE) ?? this.pyramid[0]!
  }

  protected isConverted(image: GeoTIFFImage): boolean {
    return this.style.bands.length === 0 && CONVERTED_PHOTOMETRICS.has(image.getFileDirectory().getValue('PhotometricInterpretation') as number)
  }

  protected valueRangeOf(image: GeoTIFFImage): readonly [number, number] {
    if (this.palette !== null) return [0, 1]

    const [low, high] = resolveValueRange(this.style, image.getBitsPerSample(0), image.getSampleFormat(0) === UNSIGNED_INTEGER)
    const isInverted = this.style.valueRange === null && image.getFileDirectory().getValue('PhotometricInterpretation') === PHOTOMETRIC_WHITE_IS_ZERO

    return isInverted ? [high, low] : [low, high]
  }

  protected async readColors(image: GeoTIFFImage, window: ImageWindow, signal: AbortSignal | undefined): Promise<Uint8ClampedArray> {
    const count = (window[2] - window[0]) * (window[3] - window[1])
    const options = { window, interleave: true as const, ...(signal === undefined ? {} : { signal }) }

    if (this.isConverted(image)) return opaqueColors((await image.readRGB(options)) as ArrayLike<number>, count)

    const { samples, hasAlpha } = this.samplesOf(image)
    const values = await image.readRasters({ ...options, samples })
    const bits = image.getBitsPerSample(samples.at(-1))
    const pixels: RawPixels = {
      values,
      stride: samples.length,
      hasAlpha,
      opaqueValue: image.getSampleFormat(samples.at(-1)) === UNSIGNED_INTEGER ? 2 ** bits - 1 : 1,
      valueRange: this.valueRangeOf(image),
      ramp: this.palette ?? this.style.ramp,
      isPalette: this.palette !== null,
      noDataValue: this.style.noDataValue ?? this.pyramid[0]!.image.getGDALNoData(),
    }

    return colorizePixels(pixels, count)
  }

  /** The bands read: the app's, or the first one or three, then the file's alpha band when it has one. */
  protected samplesOf(image: GeoTIFFImage): { samples: number[]; hasAlpha: boolean } {
    const extraSamples = Array.from((image.getFileDirectory().getValue('ExtraSamples') as ArrayLike<number> | undefined) ?? [])
    const firstExtra = image.getSamplesPerPixel() - extraSamples.length
    const alphaIndex = extraSamples.findIndex(kind => ALPHA_SAMPLES.has(kind))
    const given = this.style.bands
    const isColor = given.length === 0 && this.palette === null && this.style.ramp === null && firstExtra >= 3
    const samples = given.length > 0 ? [...given] : isColor ? [0, 1, 2] : [0]
    const hasAlpha = alphaIndex >= 0

    if (hasAlpha) samples.push(firstExtra + alphaIndex)

    return { samples, hasAlpha }
  }
}
