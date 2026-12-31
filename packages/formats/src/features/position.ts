import type { Position } from 'geojson'

/** A latitude a hair past a pole, from a converter's rounding. */
const POLE_TOLERANCE = 1e-7

/** A position in degrees, or an error that says the file needs reprojecting. A height that is not finite is left out.
 * @internal */
export const positionOf = (longitude: number, latitude: number, height: number): Position => {
  if (!(Math.abs(longitude) <= 360 && Math.abs(latitude) <= 90 + POLE_TOLERANCE)) {
    throw new Error('Coordinates outside longitude and latitude ranges. Reproject to WGS 84 (EPSG:4326).')
  }

  const clamped = Math.min(Math.max(latitude, -90), 90)

  return Number.isFinite(height) ? [longitude, clamped, height] : [longitude, clamped]
}
