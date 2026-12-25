// Small geodesy helpers on plain numbers: no three.js, so the workers and the plugin packages share them.
import type { GeographicTuple } from './geographicTuple.js'

/** The Earth's mean radius (IUGG), metres: the sphere great-circle distances are measured on. */
export const EARTH_MEAN_RADIUS_METERS = 6_371_008.8

/**
 * The WGS84 ellipsoid's semi-major (equatorial) axis, metres. For the library's own unrolled loops; apps read the ellipsoid from `3d-tiles-renderer`.
 *
 * @internal
 */
export const WGS84_SEMI_MAJOR_AXIS_METERS = 6_378_137
const WGS84_FLATTENING = 1 / 298.257223563

/** @internal */
export const WGS84_SEMI_MINOR_AXIS_METERS = WGS84_SEMI_MAJOR_AXIS_METERS * (1 - WGS84_FLATTENING)

/**
 * The WGS84 ellipsoid's first eccentricity squared. For the library's own unrolled loops.
 *
 * @internal
 */
export const WGS84_FIRST_ECCENTRICITY_SQUARED = WGS84_FLATTENING * (2 - WGS84_FLATTENING)
const WGS84_SECOND_ECCENTRICITY_SQUARED = WGS84_FIRST_ECCENTRICITY_SQUARED / (1 - WGS84_FIRST_ECCENTRICITY_SQUARED)
const RADIANS_PER_DEGREE = Math.PI / 180

/** A geodetic position: longitude and latitude in radians, height above the WGS84 ellipsoid in metres. */
export interface GeodeticRadians {
  longitude: number
  latitude: number
  heightMeters: number
}

/**
 * Great-circle distance between two `[longitudeDegrees, latitudeDegrees]` positions, in metres, on a sphere of
 * `EARTH_MEAN_RADIUS_METERS` by the haversine formula: within about 0.5 % of the WGS84 geodesic. Allocates nothing.
 * @example
 * ```ts
 * import { greatCircleDistanceMeters } from '@earthkit/globe/geodesy'
 *
 * const parisToLondonMeters = greatCircleDistanceMeters([2.35, 48.86], [-0.13, 51.51])
 * ```
 */
export const greatCircleDistanceMeters = (from: Readonly<GeographicTuple>, to: Readonly<GeographicTuple>): number => {
  const fromLatitude = from[1] * RADIANS_PER_DEGREE
  const toLatitude = to[1] * RADIANS_PER_DEGREE
  const sinLatitude = Math.sin((toLatitude - fromLatitude) / 2)
  const sinLongitude = Math.sin(((to[0] - from[0]) * RADIANS_PER_DEGREE) / 2)
  const haversine = sinLatitude * sinLatitude + Math.cos(fromLatitude) * Math.cos(toLatitude) * sinLongitude * sinLongitude

  return 2 * EARTH_MEAN_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(haversine)))
}

/**
 * A geodetic position (longitude and latitude in radians, height above the WGS84 ellipsoid in metres) as earth-centred,
 * earth-fixed (ECEF) metres, written at 0, 1 and 2 in `target`. Allocates nothing: give it the same kind of array on
 * every call in a hot loop, and copy the three values out to fill a larger array.
 *
 * @example
 * ```ts
 * import { geodeticToEarthCentered } from '@earthkit/globe/geodesy'
 *
 * const ecef = new Float64Array(3)
 * geodeticToEarthCentered((2.35 * Math.PI) / 180, (48.86 * Math.PI) / 180, 35, ecef)
 * ```
 */
export const geodeticToEarthCentered = (longitudeRadians: number, latitudeRadians: number, heightMeters: number, target: Float64Array | number[]): void => {
  const sinLatitude = Math.sin(latitudeRadians)
  const cosLatitude = Math.cos(latitudeRadians)
  const primeVerticalRadius = WGS84_SEMI_MAJOR_AXIS_METERS / Math.sqrt(1 - WGS84_FIRST_ECCENTRICITY_SQUARED * sinLatitude * sinLatitude)

  target[0] = (primeVerticalRadius + heightMeters) * cosLatitude * Math.cos(longitudeRadians)
  target[1] = (primeVerticalRadius + heightMeters) * cosLatitude * Math.sin(longitudeRadians)
  target[2] = (primeVerticalRadius * (1 - WGS84_FIRST_ECCENTRICITY_SQUARED) + heightMeters) * sinLatitude
}

/**
 * A geodetic position with the sines and cosines of its longitude and latitude, for code that turns vectors there.
 *
 * @internal
 */
export interface GeodeticSurfacePosition extends GeodeticRadians {
  sinLongitude: number
  cosLongitude: number
  sinLatitude: number
  cosLatitude: number
}

/** Earth-centred metres. A `Vector3` is one. */
interface EarthCenteredPoint {
  x: number
  y: number
  z: number
}

const earthCenteredPoint: EarthCenteredPoint = { x: 0, y: 0, z: 0 }
const surfacePosition: GeodeticSurfacePosition = {
  longitude: 0,
  latitude: 0,
  heightMeters: 0,
  sinLongitude: 0,
  cosLongitude: 1,
  sinLatitude: 0,
  cosLatitude: 1,
}

/**
 * `earthCenteredToGeodetic`, with the sines and cosines it finds on the way: only two arctangents per point, and no
 * `Math.hypot`, which V8 runs several times slower than a square root. It reads a point, not three numbers: V8 allocates
 * each fraction passed to a function it does not inline.
 *
 * @internal
 * @hot
 */
export const earthCenteredToSurface = ({ x, y, z }: Readonly<EarthCenteredPoint>, target: GeodeticSurfacePosition): void => {
  const axisDistance = Math.sqrt(x * x + y * y)
  // On the axis every longitude is right: 0.
  const onAxis = axisDistance < 1e-9
  // Bowring's parametric latitude, as a direction.
  const parametricZ = z * WGS84_SEMI_MAJOR_AXIS_METERS
  const parametricAxis = axisDistance * WGS84_SEMI_MINOR_AXIS_METERS
  const parametricLength = Math.sqrt(parametricZ * parametricZ + parametricAxis * parametricAxis)
  // The Earth's centre (an object not placed yet) counts as under the North Pole, instead of giving NaN.
  const atCenter = parametricLength === 0
  const sinParametric = atCenter ? 1 : parametricZ / parametricLength
  const cosParametric = atCenter ? 0 : parametricAxis / parametricLength
  const normalZ = z + WGS84_SECOND_ECCENTRICITY_SQUARED * WGS84_SEMI_MINOR_AXIS_METERS * sinParametric * sinParametric * sinParametric
  const normalAxis = axisDistance - WGS84_FIRST_ECCENTRICITY_SQUARED * WGS84_SEMI_MAJOR_AXIS_METERS * cosParametric * cosParametric * cosParametric
  const normalLength = Math.sqrt(normalZ * normalZ + normalAxis * normalAxis)
  const sinLatitude = normalZ / normalLength
  const cosLatitude = normalAxis / normalLength

  target.longitude = onAxis ? 0 : Math.atan2(y, x)
  target.latitude = Math.atan2(normalZ, normalAxis)
  // Along the ellipsoid's normal: well conditioned at the poles, and an error in the latitude counts only squared.
  target.heightMeters =
    axisDistance * cosLatitude + z * sinLatitude - WGS84_SEMI_MAJOR_AXIS_METERS * Math.sqrt(1 - WGS84_FIRST_ECCENTRICITY_SQUARED * sinLatitude * sinLatitude)
  target.sinLongitude = onAxis ? 0 : y / axisDistance
  target.cosLongitude = onAxis ? 1 : x / axisDistance
  target.sinLatitude = sinLatitude
  target.cosLatitude = cosLatitude
}

/**
 * Earth-centred, earth-fixed (ECEF) metres to a geodetic position on WGS84, into `target`, with Bowring's closed form
 * (one iteration): the latitude within 0.1 mm along the ground up to 100 km of height and 1.5 mm at 400 km, the height
 * within a micrometre there, and many times faster than an iterative solver, which matters when every vertex of every
 * terrain tile is converted.
 *
 * @example
 * ```ts
 * import { earthCenteredToGeodetic, type GeodeticRadians } from '@earthkit/globe/geodesy'
 *
 * const position: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }
 * earthCenteredToGeodetic(6_378_137, 0, 0, position) // longitude 0, latitude 0, height 0
 * ```
 */
export const earthCenteredToGeodetic = (x: number, y: number, z: number, target: GeodeticRadians): GeodeticRadians => {
  earthCenteredPoint.x = x
  earthCenteredPoint.y = y
  earthCenteredPoint.z = z

  return pointToGeodetic(earthCenteredPoint, target)
}

/**
 * `earthCenteredToGeodetic` of a point, such as a `Vector3`, for code run every frame.
 *
 * @internal
 * @hot
 */
export const pointToGeodetic = (point: Readonly<EarthCenteredPoint>, target: GeodeticRadians): GeodeticRadians => {
  earthCenteredToSurface(point, surfacePosition)
  target.longitude = surfacePosition.longitude
  target.latitude = surfacePosition.latitude
  target.heightMeters = surfacePosition.heightMeters

  return target
}

/**
 * The WGS84 ellipsoid's radius of curvature along a meridian at a geodetic latitude (radians), in metres: metres per
 * radian of latitude there.
 *
 * @example
 * ```ts
 * import { meridianRadiusOfCurvatureMeters } from '@earthkit/globe/geodesy'
 *
 * const metersPerRadianOfLatitude = meridianRadiusOfCurvatureMeters((45 * Math.PI) / 180)
 * ```
 */
export const meridianRadiusOfCurvatureMeters = (latitudeRadians: number): number => {
  const sinLatitude = Math.sin(latitudeRadians)
  const denominator = 1 - WGS84_FIRST_ECCENTRICITY_SQUARED * sinLatitude * sinLatitude

  return (WGS84_SEMI_MAJOR_AXIS_METERS * (1 - WGS84_FIRST_ECCENTRICITY_SQUARED)) / denominator ** 1.5
}

/**
 * The WGS84 ellipsoid's radius of curvature in the prime vertical (east-west) at a geodetic latitude (radians), in
 * metres. Times the latitude's cosine, it gives metres per radian of longitude there.
 *
 * @example
 * ```ts
 * import { primeVerticalRadiusOfCurvatureMeters } from '@earthkit/globe/geodesy'
 *
 * const latitude = (45 * Math.PI) / 180
 * const metersPerRadianOfLongitude = primeVerticalRadiusOfCurvatureMeters(latitude) * Math.cos(latitude)
 * ```
 */
export const primeVerticalRadiusOfCurvatureMeters = (latitudeRadians: number): number => {
  const sinLatitude = Math.sin(latitudeRadians)

  return WGS84_SEMI_MAJOR_AXIS_METERS / Math.sqrt(1 - WGS84_FIRST_ECCENTRICITY_SQUARED * sinLatitude * sinLatitude)
}

/** The east, north and up unit vectors of the local frame at a position, in earth-centred coordinates. */
export interface EastNorthUpAxes {
  east: [number, number, number]
  north: [number, number, number]
  up: [number, number, number]
}

/**
 * The local frame at a longitude and latitude: east, north and up as unit vectors in earth-centred coordinates.
 *
 * @example
 * ```ts
 * import { eastNorthUpAxes } from '@earthkit/globe/geodesy'
 *
 * const { east, north, up } = eastNorthUpAxes(0, Math.PI / 2) // at the north pole, up is +z
 * console.log(east, north, up)
 * ```
 */
export const eastNorthUpAxes = (longitudeRadians: number, latitudeRadians: number): EastNorthUpAxes => {
  const sinLongitude = Math.sin(longitudeRadians)
  const cosLongitude = Math.cos(longitudeRadians)
  const sinLatitude = Math.sin(latitudeRadians)
  const cosLatitude = Math.cos(latitudeRadians)

  return {
    east: [-sinLongitude, cosLongitude, 0],
    north: [-sinLatitude * cosLongitude, -sinLatitude * sinLongitude, cosLatitude],
    up: [cosLatitude * cosLongitude, cosLatitude * sinLongitude, sinLatitude],
  }
}
