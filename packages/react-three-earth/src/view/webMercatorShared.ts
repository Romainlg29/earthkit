// Web Mercator helpers with no imports, so workers and the core can share them without pulling in the rest of the view. Internal: not exported from the package.

/** Brings degrees into [-180, 180). Pure arithmetic, so workers can import it. */
export const wrapLongitudeDegrees = (longitudeDegrees: number): number => {
  return ((((longitudeDegrees + 180) % 360) + 360) % 360) - 180
}

/** The latitude where the Web Mercator square ends, in degrees: about 85.0511°. */
export const WEB_MERCATOR_MAX_LATITUDE_DEGREES = (Math.atan(Math.sinh(Math.PI)) * 180) / Math.PI

/** Latitude (degrees) to y of the unit Web Mercator square: 0.5 at the equator, growing to the north. Latitudes beyond the edge clamp to it. */
export const latitudeDegreesToNormalizedMercatorY = (latitudeDegrees: number): number => {
  const clamped = Math.min(Math.max(latitudeDegrees, -WEB_MERCATOR_MAX_LATITUDE_DEGREES), WEB_MERCATOR_MAX_LATITUDE_DEGREES)
  const latitude = (clamped * Math.PI) / 180

  return 0.5 + Math.log(Math.tan(Math.PI / 4 + latitude / 2)) / (2 * Math.PI)
}

/**
 * Latitude, radians, of a point a fraction of the way down the Web Mercator square (0 at the top, north). For a tile
 * row `row` of zoom `z` the fraction is `row / 2 ** z`.
 */
export const mercatorRowToLatitude = (fraction: number): number => {
  return Math.atan(Math.sinh(Math.PI * (1 - 2 * fraction)))
}
