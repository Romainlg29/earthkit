/**
 * Axis-aligned rectangles in normalised Web Mercator space, the space terrain regions and vector tiles are
 * laid out in: x from 0 (180° W) to 1 (180° E), y from 0 (south edge, about 85.05° S) to 1 (north edge).
 * Worker-safe: no three.js.
 */

import { WEB_MERCATOR_MAX_LATITUDE_DEGREES, latitudeDegreesToNormalizedMercatorY, wrapLongitudeDegrees } from '../../view/webMercatorShared.js'

/** A rectangle in normalised Web Mercator space (y grows to the north). */
export interface MercatorRectangle {
  minimumX: number
  minimumY: number
  maximumX: number
  maximumY: number
}

/** A longitude-latitude box; the same shape as `GeographicBounds` in `core/camera.ts`. */
interface Bounds {
  westDegrees: number
  southDegrees: number
  eastDegrees: number
  northDegrees: number
}

/** Zero-size bounds (a point or a line) are widened by this much, so they touch the tiles they lie on. */
const POINT_HALF_SIZE = 1e-12

const longitudeToX = (longitudeDegrees: number): number => {
  return (longitudeDegrees + 180) / 360
}

/** Latitudes past the projection's edge clamp to it (0 or 1). */
const latitudeToY = (latitudeDegrees: number): number => {
  if (latitudeDegrees >= WEB_MERCATOR_MAX_LATITUDE_DEGREES) return 1

  if (latitudeDegrees <= -WEB_MERCATOR_MAX_LATITUDE_DEGREES) return 0

  return latitudeDegreesToNormalizedMercatorY(latitudeDegrees)
}

/**
 * Converts geographic bounds to one rectangle, or two when they cross the antimeridian. The span runs east
 * from `westDegrees` to `eastDegrees` (across the antimeridian when west is greater); longitudes outside
 * [-180, 180) wrap. Bounds 360° wide or more span every longitude.
 */
export const boundsToMercatorRectangles = ({ westDegrees, southDegrees, eastDegrees, northDegrees }: Bounds): MercatorRectangle[] => {
  for (const [name, value] of Object.entries({ westDegrees, southDegrees, eastDegrees, northDegrees })) {
    if (!Number.isFinite(value)) throw new Error(`invalidate: \`${name}\` is ${value}; pass finite degrees, or no bounds to redraw everything.`)
  }

  if (southDegrees > northDegrees) {
    throw new Error(`invalidate: southDegrees (${southDegrees}) is north of northDegrees (${northDegrees}); swap them.`)
  }

  const pointY = southDegrees === northDegrees ? POINT_HALF_SIZE : 0
  const minimumY = latitudeToY(southDegrees) - pointY
  const maximumY = latitudeToY(northDegrees) + pointY
  const crossesWithoutWrapping = westDegrees > eastDegrees
  const spanDegrees = crossesWithoutWrapping ? eastDegrees + 360 - westDegrees : eastDegrees - westDegrees

  if (spanDegrees >= 360) return [{ minimumX: 0, minimumY, maximumX: 1, maximumY }]

  const pointX = spanDegrees === 0 ? POINT_HALF_SIZE : 0
  const west = longitudeToX(wrapLongitudeDegrees(westDegrees)) - pointX
  const east = west + spanDegrees / 360 + 2 * pointX

  if (east <= 1) return [{ minimumX: west, minimumY, maximumX: east, maximumY }]

  return [
    { minimumX: west, minimumY, maximumX: 1, maximumY },
    { minimumX: 0, minimumY, maximumX: east - 1, maximumY },
  ]
}

/** Whether two rectangles overlap; rectangles that only share an edge do not. */
export const rectanglesOverlap = (first: MercatorRectangle, second: MercatorRectangle): boolean => {
  return first.minimumX < second.maximumX && second.minimumX < first.maximumX && first.minimumY < second.maximumY && second.minimumY < first.maximumY
}

/** The rectangle of tile x, y (rows from the north) at zoom z. */
const tileRectangle = (x: number, y: number, z: number): MercatorRectangle => {
  const size = 1 / 2 ** z

  return { minimumX: x * size, minimumY: 1 - (y + 1) * size, maximumX: (x + 1) * size, maximumY: 1 - y * size }
}

/** Whether tile x, y, z overlaps any of the rectangles; `null` stands for everywhere. */
export const tileOverlaps = (x: number, y: number, z: number, rectangles: readonly MercatorRectangle[] | null): boolean => {
  if (rectangles === null) return true

  const tile = tileRectangle(x, y, z)

  return rectangles.some(rectangle => rectanglesOverlap(tile, rectangle))
}

/**
 * Whether `tile`, widened by `marginTiles` of its own tiles on every side (data a tile holds from beyond its edges:
 * GeoJSON's buffer), overlaps any of the rectangles; `null` stands for everywhere. Wraps at the antimeridian.
 */
export const tileOverlapsWithMargin = (
  { x, y, z }: { x: number; y: number; z: number },
  rectangles: readonly MercatorRectangle[] | null,
  marginTiles: number,
): boolean => {
  if (rectangles === null) return true

  const tile = tileRectangle(x, y, z)
  const margin = marginTiles / 2 ** z
  const widened = { minimumX: tile.minimumX - margin, minimumY: tile.minimumY - margin, maximumX: tile.maximumX + margin, maximumY: tile.maximumY + margin }

  return rectangles.some(
    rectangle =>
      rectanglesOverlap(widened, rectangle) ||
      rectanglesOverlap(widened, { ...rectangle, minimumX: rectangle.minimumX - 1, maximumX: rectangle.maximumX - 1 }) ||
      rectanglesOverlap(widened, { ...rectangle, minimumX: rectangle.minimumX + 1, maximumX: rectangle.maximumX + 1 }),
  )
}
