import { transverseMercatorForward, transverseMercatorInverse, type TransverseMercatorParameters } from './transverseMercator.js'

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

const EARTH_RADIUS_METERS = 6378137
const DEGREES = 180 / Math.PI
const UTM_SCALE = 0.9996
const UTM_FALSE_EASTING_METERS = 500_000
const UTM_SOUTH_FALSE_NORTHING_METERS = 10_000_000

/** Longitude and latitude in degrees: WGS 84, NAD83, ETRS89, NAD83(2011) and WGS 84 in three dimensions, all within a couple of metres. */
const GEOGRAPHIC_CODES = new Set([4326, 4269, 4258, 6318, 4979])
const WEB_MERCATOR_CODES = new Set([3857, 900913, 3785, 102100, 102113])
/** First and last codes of each family of UTM zones, with the zone of the first. */
const UTM_FAMILIES = [
  { first: 32601, last: 32660, zone: 1, south: false },
  { first: 32701, last: 32760, zone: 1, south: true },
  // ETRS89 (Europe), NAD83 and NAD83(2011) (North America), GDA94 and GDA2020 (Australia).
  { first: 25828, last: 25838, zone: 28, south: false },
  { first: 26901, last: 26923, zone: 1, south: false },
  { first: 6330, last: 6348, zone: 1, south: false },
  { first: 28348, last: 28358, zone: 48, south: true },
  { first: 7846, last: 7859, zone: 46, south: true },
]

/** National transverse Mercator grids on datums close to WGS 84, always in GeoTIFF easting/northing order. */
const NATIONAL_GRIDS = new Map<number, TransverseMercatorParameters>([
  [2193, { centralMeridianDegrees: 173, scale: 0.9996, falseEastingMeters: 1_600_000, falseNorthingMeters: 10_000_000 }],
  [3006, { centralMeridianDegrees: 15, scale: 0.9996, falseEastingMeters: 500_000, falseNorthingMeters: 0 }],
  [3067, { centralMeridianDegrees: 27, scale: 0.9996, falseEastingMeters: 500_000, falseNorthingMeters: 0 }],
  [2180, { centralMeridianDegrees: 19, scale: 0.9993, falseEastingMeters: 500_000, falseNorthingMeters: -5_300_000 }],
])

const geographic: GeoTiffProjection = {
  forward: ([longitude, latitude]) => [longitude, latitude],
  inverse: ([longitude, latitude]) => [longitude, latitude],
}

const webMercator: GeoTiffProjection = {
  forward: ([longitude, latitude]) => [(longitude / DEGREES) * EARTH_RADIUS_METERS, Math.asinh(Math.tan(latitude / DEGREES)) * EARTH_RADIUS_METERS],
  inverse: ([x, y]) => [(x / EARTH_RADIUS_METERS) * DEGREES, Math.atan(Math.sinh(y / EARTH_RADIUS_METERS)) * DEGREES],
}

const transverseMercator = (parameters: TransverseMercatorParameters): GeoTiffProjection => ({
  forward: coordinates => transverseMercatorForward(coordinates, parameters),
  inverse: coordinates => transverseMercatorInverse(coordinates, parameters),
})

const utm = (zone: number, south: boolean): GeoTiffProjection =>
  transverseMercator({
    centralMeridianDegrees: zone * 6 - 183,
    scale: UTM_SCALE,
    falseEastingMeters: UTM_FALSE_EASTING_METERS,
    falseNorthingMeters: south ? UTM_SOUTH_FALSE_NORTHING_METERS : 0,
  })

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

  const grid = NATIONAL_GRIDS.get(code)

  if (grid !== undefined) return transverseMercator(grid)

  const family = UTM_FAMILIES.find(({ first, last }) => code >= first && code <= last)

  return family === undefined ? null : utm(family.zone + code - family.first, family.south)
}
