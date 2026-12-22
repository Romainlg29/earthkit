/** The distances between lines a graticule picks from, in degrees: round ones, down to a second. */
const SPACINGS_DEGREES = [30, 15, 10, 5, 2, 1, 30 / 60, 20 / 60, 10 / 60, 5 / 60, 2 / 60, 1 / 60, 30 / 3600, 20 / 3600, 10 / 3600, 5 / 3600, 2 / 3600, 1 / 3600]

/**
 * The closest lines that stay `minimumSpacingPixels` apart at a zoom.
 *
 * @internal
 */
export const chooseSpacingDegrees = (zoom: number, minimumSpacingPixels: number): number => {
  const pixelsPerDegree = (512 * 2 ** zoom) / 360

  return SPACINGS_DEGREES.findLast(spacing => spacing * pixelsPerDegree >= minimumSpacingPixels) ?? SPACINGS_DEGREES[0]!
}

/** Lines closer than this would fill a region's texture with one even tint. */
const CLOSEST_LINES_TEXELS = 6

/**
 * The distance between the lines drawn in a region: the grid's own, or every second, fourth… line of it in regions so far
 * away that all of them would run together, thousands of them.
 *
 * @internal
 */
export const regionSpacingDegrees = (spacingDegrees: number, regionZoom: number): number => {
  const texelsPerDegree = (512 * 2 ** regionZoom) / 360
  let spacing = spacingDegrees

  while (spacing * texelsPerDegree < CLOSEST_LINES_TEXELS && spacing < 90) spacing *= 2

  return spacing
}

/**
 * An angle as maps write it: `48° 30′ N`, with as many parts as the grid's spacing needs.
 *
 * @example
 * ```ts
 * import { formatGraticuleAngle } from '@earthkit/data-layers'
 *
 * console.log(formatGraticuleAngle(-4.5, 'longitude', 0.5)) // 4° 30′ W
 * ```
 */
export const formatGraticuleAngle = (degrees: number, axis: 'longitude' | 'latitude', spacingDegrees: number): string => {
  // The nearest whole second: grid lines all lie on one.
  const angle = axis === 'longitude' ? turnTowards(degrees, 0) : degrees
  const seconds = Math.round(Math.abs(angle) * 3600)
  const parts = [`${Math.floor(seconds / 3600)}°`]

  if (spacingDegrees < 1) parts.push(`${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}′`)

  if (spacingDegrees < 1 / 60 - 1e-9) parts.push(`${String(seconds % 60).padStart(2, '0')}″`)

  const isPlain = seconds === 0 || (axis === 'longitude' && seconds === 180 * 3600)

  if (!isPlain) parts.push(axis === 'longitude' ? (angle > 0 ? 'E' : 'W') : angle > 0 ? 'N' : 'S')

  return parts.join(' ')
}

/**
 * A longitude brought within half a turn of another.
 *
 * @internal
 */
export const turnTowards = (longitudeDegrees: number, otherDegrees: number): number =>
  longitudeDegrees - Math.round((longitudeDegrees - otherDegrees) / 360) * 360

/** Where a grid line crosses between two samples along an edge of the screen. */
export interface GridCrossing {
  degrees: number
  /** How far from the first sample to the second, 0 to 1. */
  share: number
}

/**
 * The grid line between two angles, or null when none lies between, or several do (the horizon, a pole).
 *
 * @internal
 */
export const findGridCrossing = (first: number, second: number, spacingDegrees: number): GridCrossing | null => {
  if (Math.abs(second - first) > Math.min(spacingDegrees * 2, 90)) return null

  const from = Math.floor(first / spacingDegrees)
  const to = Math.floor(second / spacingDegrees)

  if (from === to) return null

  const degrees = Math.max(from, to) * spacingDegrees

  return { degrees, share: (degrees - first) / (second - first) }
}
