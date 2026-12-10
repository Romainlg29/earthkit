/**
 * Web Mercator (EPSG:3857) and WGS84 helpers for the flat map, in double precision.
 *
 * The flat map uses spherical Web Mercator on geodetic latitudes, the projection XYZ raster servers use, so
 * a tile of OpenStreetMap is a square on the map. Heights are scaled by the projection's local scale
 * factor, `1 / cos(latitude)`, like horizontal distances: the map is conformal in three dimensions and
 * mountains keep their shape at every latitude.
 */

/** Radius of the Web Mercator sphere: WGS84's semi-major axis. */
export const WEB_MERCATOR_RADIUS_METERS = 6_378_137

/** The latitude where the Web Mercator square ends, about 85.0511°. */
export const WEB_MERCATOR_MAX_LATITUDE_RADIANS = 2 * Math.atan(Math.exp(Math.PI)) - Math.PI / 2

/** Half the width of the Web Mercator square: about 20,037 km. */
export const WEB_MERCATOR_HALF_EXTENT_METERS = Math.PI * WEB_MERCATOR_RADIUS_METERS

/**
 * A latitude brought within the Web Mercator square, radians (about ±85.05°).
 *
 * @example
 * ```ts
 * import { clampLatitudeToWebMercator } from '@earthkit/globe/geodesy'
 *
 * const edge = clampLatitudeToWebMercator(Math.PI / 2) // about 1.4844 rad
 * ```
 */
export const clampLatitudeToWebMercator = (latitudeRadians: number): number => {
  return Math.min(Math.max(latitudeRadians, -WEB_MERCATOR_MAX_LATITUDE_RADIANS), WEB_MERCATOR_MAX_LATITUDE_RADIANS)
}

/**
 * Web Mercator y in metres. Latitudes beyond about ±85.05° are clamped to the edge of the square.
 *
 * @example
 * ```ts
 * import { latitudeToMercatorY } from '@earthkit/globe/geodesy'
 *
 * const y = latitudeToMercatorY((48.86 * Math.PI) / 180) // metres north of the equator on the map
 * ```
 */
export const latitudeToMercatorY = (latitudeRadians: number): number => {
  const latitude = clampLatitudeToWebMercator(latitudeRadians)

  return WEB_MERCATOR_RADIUS_METERS * Math.log(Math.tan(Math.PI / 4 + latitude / 2))
}

/**
 * The latitude of a Web Mercator y, radians: the inverse of `latitudeToMercatorY`.
 *
 * @example
 * ```ts
 * import { mercatorYToLatitude, latitudeToMercatorY } from '@earthkit/globe/geodesy'
 *
 * const latitude = mercatorYToLatitude(latitudeToMercatorY(0.5)) // 0.5
 * ```
 */
export const mercatorYToLatitude = (yMeters: number): number => {
  return 2 * Math.atan(Math.exp(yMeters / WEB_MERCATOR_RADIUS_METERS)) - Math.PI / 2
}

/**
 * Web Mercator x in metres of a longitude in radians (longitude 0 is x 0).
 *
 * @example
 * ```ts
 * import { longitudeToMercatorX } from '@earthkit/globe/geodesy'
 *
 * const x = longitudeToMercatorX(Math.PI) // half the width of the square
 * ```
 */
export const longitudeToMercatorX = (longitudeRadians: number): number => {
  return WEB_MERCATOR_RADIUS_METERS * longitudeRadians
}

/**
 * The longitude of a Web Mercator x, radians: the inverse of `longitudeToMercatorX`.
 *
 * @example
 * ```ts
 * import { mercatorXToLongitude } from '@earthkit/globe/geodesy'
 *
 * const longitude = mercatorXToLongitude(0)
 * ```
 */
export const mercatorXToLongitude = (xMeters: number): number => {
  return xMeters / WEB_MERCATOR_RADIUS_METERS
}

/**
 * How much Web Mercator enlarges lengths at a latitude: `1 / cos(latitude)`, clamped at the edge of the
 * square.
 *
 * @example
 * ```ts
 * import { mercatorScaleFactor } from '@earthkit/globe/geodesy'
 *
 * const enlargement = mercatorScaleFactor(Math.PI / 3) // 2: lengths at 60° appear twice as long
 * ```
 */
export const mercatorScaleFactor = (latitudeRadians: number): number => {
  return 1 / Math.cos(clampLatitudeToWebMercator(latitudeRadians))
}

/**
 * Brings a longitude within half a turn of a reference longitude, so a tile never straddles ±180° on the map.
 *
 * @example
 * ```ts
 * import { unwrapLongitude } from '@earthkit/globe/geodesy'
 *
 * // 179° and -179° are 2° apart: bring -179° next to a reference at 179°.
 * const unwrapped = unwrapLongitude((-179 * Math.PI) / 180, (179 * Math.PI) / 180)
 * ```
 */
export const unwrapLongitude = (longitudeRadians: number, referenceRadians: number): number => {
  let longitude = longitudeRadians

  while (longitude - referenceRadians > Math.PI) longitude -= 2 * Math.PI

  while (longitude - referenceRadians < -Math.PI) longitude += 2 * Math.PI

  return longitude
}

const WEB_MERCATOR_WORLD_WIDTH_METERS = 2 * WEB_MERCATOR_HALF_EXTENT_METERS

/**
 * Shifts a Web Mercator x by whole world widths to within half a world of a reference x.
 *
 * @example
 * ```ts
 * import { wrapMercatorXNear } from '@earthkit/globe/geodesy'
 *
 * const x = wrapMercatorXNear(-20_000_000, 20_000_000) // about 20,075,000, next to the reference
 * ```
 */
export const wrapMercatorXNear = (xMeters: number, referenceXMeters: number): number => {
  return xMeters - Math.round((xMeters - referenceXMeters) / WEB_MERCATOR_WORLD_WIDTH_METERS) * WEB_MERCATOR_WORLD_WIDTH_METERS
}
