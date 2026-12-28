import { DEGREES, SEMI_MAJOR_AXIS_METERS } from './ellipsoid.js'
import { gridOfCode } from './gridCodes.js'

/**
 * Takes positions to and from a file's coordinate system, both as `[x, y]` pairs. A proj4 converter
 * (`proj4('+proj=lcc …')`) is one.
 */
export interface GeoTiffProjection {
  /** `[longitudeDegrees, latitudeDegrees]` to the file's coordinates; NaN where the projection does not reach. */
  forward(coordinates: [number, number]): number[]
  /** The file's coordinates to `[longitudeDegrees, latitudeDegrees]`. */
  inverse(coordinates: [number, number]): number[]
}

/** Longitude and latitude in degrees on WGS 84, and on the datums of the grids built in, all within a couple of metres of it. */
const GEOGRAPHIC_CODES = new Set([4326, 4979, 4258, 4269, 4617, 4759, 6318, 4171, 9777, 9782, 4167, 4283, 7844, 4674, 4490, 4612, 6668, 4737])
const WEB_MERCATOR_CODES = new Set([3857, 900913, 3785, 102100, 102113])

const geographic: GeoTiffProjection = {
  forward: ([longitude, latitude]) => [longitude, latitude],
  inverse: ([longitude, latitude]) => [longitude, latitude],
}

const webMercator: GeoTiffProjection = {
  forward: ([longitude, latitude]) => [(longitude / DEGREES) * SEMI_MAJOR_AXIS_METERS, Math.asinh(Math.tan(latitude / DEGREES)) * SEMI_MAJOR_AXIS_METERS],
  inverse: ([x, y]) => [(x / SEMI_MAJOR_AXIS_METERS) * DEGREES, Math.atan(Math.sinh(y / SEMI_MAJOR_AXIS_METERS)) * DEGREES],
}

/**
 * Whether the code's coordinates are longitudes and latitudes, which wrap around the Earth.
 *
 * @internal
 */
export const isGeographicCode = (code: number | null): boolean => code !== null && GEOGRAPHIC_CODES.has(code)

/**
 * The built-in projection of an EPSG code, or null for one the app has to give.
 *
 * @internal
 */
export const projectionOfCode = (code: number | null): GeoTiffProjection | null => {
  if (code === null) return null

  if (GEOGRAPHIC_CODES.has(code)) return geographic

  if (WEB_MERCATOR_CODES.has(code)) return webMercator

  return gridOfCode(code)
}
