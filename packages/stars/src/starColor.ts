/** The sun's effective temperature, kelvins: colours are given relative to it, since the sky draws starlight in the sun's colour. */
const SUN_TEMPERATURE_KELVINS = 5772

/** The B − V colour index taken for a star whose catalogue gives none: a sun-like star. */
export const DEFAULT_COLOR_INDEX = 0.65

/**
 * A star's effective temperature from its B − V colour index, kelvins (Ballesteros 2012, a blackbody fit good to a few per
 * cent from about 3 000 to 25 000 K).
 *
 * @example
 * ```ts
 * import { getTemperatureFromColorIndex } from '@earthkit/stars'
 *
 * const vega = getTemperatureFromColorIndex(0) // about 10 000 K
 * const betelgeuse = getTemperatureFromColorIndex(1.85) // about 3 300 K
 * ```
 */
export const getTemperatureFromColorIndex = (colorIndex: number): number => {
  return 4600 * (1 / (0.92 * colorIndex + 1.7) + 1 / (0.92 * colorIndex + 0.62))
}

/** Linear sRGB of a blackbody of luminance 1, from the Planckian locus's chromaticity (Kim et al. 2002), written into `target` at `offset`. */
const writeBlackbodyColor = (temperatureKelvins: number, target: Float32Array | number[], offset: number): void => {
  const kelvins = Math.min(Math.max(temperatureKelvins, 1667), 25_000)
  const inverse = 1000 / kelvins
  const x =
    kelvins <= 4000
      ? -0.2661239 * inverse ** 3 - 0.234_358_9 * inverse ** 2 + 0.877_695_6 * inverse + 0.17991
      : -3.0258469 * inverse ** 3 + 2.107_037_9 * inverse ** 2 + 0.222_634_7 * inverse + 0.24039
  const y =
    kelvins <= 2222
      ? -1.1063814 * x ** 3 - 1.3481102 * x ** 2 + 2.18555832 * x - 0.20219683
      : kelvins <= 4000
        ? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
        : 3.081758 * x ** 3 - 5.8733867 * x ** 2 + 3.75112997 * x - 0.37001483
  const big = x / y
  const small = (1 - x - y) / y

  // XYZ (Y = 1) to linear sRGB; the reddest and bluest stars fall just outside the gamut.
  target[offset] = Math.max(3.2406 * big - 1.5372 - 0.4986 * small, 0)
  target[offset + 1] = Math.max(-0.9689 * big + 1.8758 + 0.0415 * small, 0)
  target[offset + 2] = Math.max(0.0557 * big - 0.204 + 1.057 * small, 0)
}

const sunColor: number[] = [0, 0, 0]

writeBlackbodyColor(SUN_TEMPERATURE_KELVINS, sunColor, 0)

/**
 * A star's colour from its B − V index, relative to the sun's and of luminance 1 (Rec. 709 weights): what the sky
 * multiplies its sunlight by to draw the star. Writes three values into `target` at `offset`.
 *
 * @param colorIndex B − V, magnitudes; NaN for unknown (a sun-like star).
 *
 * @example
 * ```ts
 * import { writeStarColor } from '@earthkit/stars'
 *
 * const rgb = new Float32Array(3)
 *
 * writeStarColor(1.85, rgb, 0) // Betelgeuse: orange
 * ```
 */
export const writeStarColor = (colorIndex: number, target: Float32Array | number[], offset: number): void => {
  writeBlackbodyColor(getTemperatureFromColorIndex(Number.isNaN(colorIndex) ? DEFAULT_COLOR_INDEX : colorIndex), target, offset)
  const red = target[offset]! / sunColor[0]!
  const green = target[offset + 1]! / sunColor[1]!
  const blue = target[offset + 2]! / sunColor[2]!
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue

  target[offset] = red / luminance
  target[offset + 1] = green / luminance
  target[offset + 2] = blue / luminance
}
