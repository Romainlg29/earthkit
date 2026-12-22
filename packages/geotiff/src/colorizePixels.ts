import type { TypedArray } from 'geotiff'

import type { GeoTiffStyle } from './readerMessages.js'

const RAMP_ENTRIES = 256

/** Raw values of a window, bands interleaved, and how they read as colours. */
export interface RawPixels {
  values: TypedArray
  /** Values per pixel: the bands drawn, then alpha when there is one. */
  stride: number
  hasAlpha: boolean
  /** The value that is fully opaque in the alpha band. */
  opaqueValue: number
  valueRange: readonly [number, number]
  /** RGBA bytes: over the range for a single band, or by value for a palette. */
  ramp: Uint8Array | null
  isPalette: boolean
  noDataValue: number | null
}

const isMissing = (value: number, noDataValue: number | null): boolean => value === noDataValue || Number.isNaN(value)

/** Whether every band of a pixel holds no data. @hot */
const isEmptyPixel = (pixels: RawPixels, offset: number, bands: number): boolean => {
  for (let band = 0; band < bands; band++) if (!isMissing(pixels.values[offset + band]!, pixels.noDataValue)) return false

  return true
}

/**
 * Values to RGBA bytes: stretched over the range, looked up in the ramp or the palette, clear where there is no data. @hot
 *
 * @internal
 */
export const colorizePixels = (pixels: RawPixels, count: number): Uint8ClampedArray => {
  const { values, stride, ramp, isPalette } = pixels
  const colors = new Uint8ClampedArray(count * 4)
  const bands = pixels.hasAlpha ? stride - 1 : stride
  const low = pixels.valueRange[0]
  const scale = 1 / (pixels.valueRange[1] - low)
  const greenBand = bands > 1 ? 1 : 0
  const blueBand = bands > 2 ? 2 : 0

  for (let pixel = 0; pixel < count; pixel++) {
    const offset = pixel * stride
    const output = pixel * 4

    if (isEmptyPixel(pixels, offset, bands)) continue

    const alpha = pixels.hasAlpha ? values[offset + bands]! / pixels.opaqueValue : 1

    if (ramp === null) {
      colors[output] = (values[offset]! - low) * scale * 255
      colors[output + 1] = (values[offset + greenBand]! - low) * scale * 255
      colors[output + 2] = (values[offset + blueBand]! - low) * scale * 255
      colors[output + 3] = alpha * 255
      continue
    }

    const entry = isPalette ? values[offset]! : Math.round(Math.min(Math.max((values[offset]! - low) * scale, 0), 1) * (RAMP_ENTRIES - 1))

    colors[output] = ramp[entry * 4]!
    colors[output + 1] = ramp[entry * 4 + 1]!
    colors[output + 2] = ramp[entry * 4 + 2]!
    colors[output + 3] = ramp[entry * 4 + 3]! * alpha
  }

  return colors
}

/**
 * Adds an alpha of 255 to RGB bytes.
 *
 * @internal
 */
export const opaqueColors = (values: ArrayLike<number>, count: number): Uint8ClampedArray => {
  const colors = new Uint8ClampedArray(count * 4)

  for (let pixel = 0; pixel < count; pixel++) {
    colors[pixel * 4] = values[pixel * 3]!
    colors[pixel * 4 + 1] = values[pixel * 3 + 1]!
    colors[pixel * 4 + 2] = values[pixel * 3 + 2]!
    colors[pixel * 4 + 3] = 255
  }

  return colors
}

/**
 * Clears the pixels the file's transparency mask leaves out.
 *
 * @internal
 */
export const applyMask = (colors: Uint8ClampedArray, mask: ArrayLike<number>): void => {
  for (let pixel = 0; pixel < mask.length; pixel++) if (mask[pixel] === 0) colors[pixel * 4 + 3] = 0
}

/**
 * A TIFF colour map (16-bit reds, then greens, then blues) as RGBA bytes.
 *
 * @internal
 */
export const paletteRamp = (colorMap: ArrayLike<number>): Uint8Array => {
  const entries = colorMap.length / 3
  const ramp = new Uint8Array(entries * 4)

  for (let entry = 0; entry < entries; entry++) {
    ramp[entry * 4] = colorMap[entry]! >> 8
    ramp[entry * 4 + 1] = colorMap[entry + entries]! >> 8
    ramp[entry * 4 + 2] = colorMap[entry + 2 * entries]! >> 8
    ramp[entry * 4 + 3] = 255
  }

  return ramp
}

/**
 * The style's range, or the whole range of the file's integers.
 *
 * @internal
 */
export const resolveValueRange = (style: GeoTiffStyle, bitsPerSample: number, isUnsignedInteger: boolean): readonly [number, number] => {
  if (style.valueRange !== null) return style.valueRange

  if (isUnsignedInteger) return [0, 2 ** bitsPerSample - 1]

  throw new Error('its values are not colours: pass `valueRange` (the values drawn darkest and brightest), or `colorStops` for a single band.')
}
