// The vector maths placing runs per candidate: every function writes into a target, so a tile allocates nothing per object.

const WGS84_SEMI_MAJOR_AXIS = 6_378_137
const WGS84_FLATTENING = 1 / 298.257223563
const WGS84_SEMI_MINOR_AXIS = WGS84_SEMI_MAJOR_AXIS * (1 - WGS84_FLATTENING)
const WGS84_ECCENTRICITY_SQUARED = WGS84_FLATTENING * (2 - WGS84_FLATTENING)
const WGS84_SECOND_ECCENTRICITY_SQUARED = WGS84_ECCENTRICITY_SQUARED / (1 - WGS84_ECCENTRICITY_SQUARED)

/**
 * ECEF metres to longitude and latitude in radians (Bowring's formula, well under a millimetre near the surface).
 * @hot
 * @example
 * import { toGeodetic } from '@earthkit/scatter/placement'
 *
 * // A point on the equator at the prime meridian: longitude and latitude 0.
 * const [longitudeRadians, latitudeRadians] = toGeodetic(6_378_137, 0, 0, [0, 0])
 */
export const toGeodetic = (x: number, y: number, z: number, target: number[]): number[] => {
  const distanceFromAxis = Math.sqrt(x * x + y * y)
  // The parametric latitude's sine and cosine, without the angle: this runs for every vertex and every object.
  const parametricZ = z * WGS84_SEMI_MAJOR_AXIS
  const parametricAxis = distanceFromAxis * WGS84_SEMI_MINOR_AXIS
  const parametricLength = Math.sqrt(parametricZ * parametricZ + parametricAxis * parametricAxis)
  const sine = parametricZ / parametricLength
  const cosine = parametricAxis / parametricLength

  target[0] = Math.atan2(y, x)
  target[1] = Math.atan2(
    z + WGS84_SECOND_ECCENTRICITY_SQUARED * WGS84_SEMI_MINOR_AXIS * sine * sine * sine,
    distanceFromAxis - WGS84_ECCENTRICITY_SQUARED * WGS84_SEMI_MAJOR_AXIS * cosine * cosine * cosine,
  )

  return target
}

/**
 * Internal: height above the ellipsoid of an ECEF point (metres) at its geodetic latitude.
 * @internal
 * @hot
 */
export const ellipsoidHeight = (x: number, y: number, z: number, latitude: number): number => {
  const sine = Math.sin(latitude)

  return Math.sqrt(x * x + y * y) * Math.cos(latitude) + z * sine - WGS84_SEMI_MAJOR_AXIS * Math.sqrt(1 - WGS84_ECCENTRICITY_SQUARED * sine * sine)
}

/**
 * Internal: a point of a mesh's frame (`source`, xyz) through its column-major world matrix, into `target`.
 * @internal
 * @hot
 */
export const transformPoint = (matrix: number[], source: readonly number[], target: number[]): void => {
  const x = source[0]!
  const y = source[1]!
  const z = source[2]!

  target[0] = matrix[0]! * x + matrix[4]! * y + matrix[8]! * z + matrix[12]!
  target[1] = matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!
  target[2] = matrix[2]! * x + matrix[6]! * y + matrix[10]! * z + matrix[14]!
}

/**
 * Internal: a triangle's normal in the mesh's frame (either side), into `target`.
 * @internal
 * @hot
 */
export const faceNormal = (positions: Float32Array, vertices: readonly number[], target: number[]): void => {
  const first = vertices[0]! * 3
  const second = vertices[1]! * 3
  const third = vertices[2]! * 3
  const firstX = positions[second]! - positions[first]!
  const firstY = positions[second + 1]! - positions[first + 1]!
  const firstZ = positions[second + 2]! - positions[first + 2]!
  const secondX = positions[third]! - positions[first]!
  const secondY = positions[third + 1]! - positions[first + 1]!
  const secondZ = positions[third + 2]! - positions[first + 2]!

  target[0] = firstY * secondZ - firstZ * secondY
  target[1] = firstZ * secondX - firstX * secondZ
  target[2] = firstX * secondY - firstY * secondX
}

/**
 * Internal: the inverse of a column-major matrix's upper 3 × 3 (rotation and scale), row-major, into `target`.
 * @internal
 */
export const invertRotation = (matrix: number[], target: number[]): number[] => {
  const xx = matrix[0]!
  const xy = matrix[4]!
  const xz = matrix[8]!
  const yx = matrix[1]!
  const yy = matrix[5]!
  const yz = matrix[9]!
  const zx = matrix[2]!
  const zy = matrix[6]!
  const zz = matrix[10]!
  const determinant = xx * (yy * zz - yz * zy) - xy * (yx * zz - yz * zx) + xz * (yx * zy - yy * zx)
  const inverse = 1 / determinant

  target[0] = (yy * zz - yz * zy) * inverse
  target[1] = (xz * zy - xy * zz) * inverse
  target[2] = (xy * yz - xz * yy) * inverse
  target[3] = (yz * zx - yx * zz) * inverse
  target[4] = (xx * zz - xz * zx) * inverse
  target[5] = (xz * yx - xx * yz) * inverse
  target[6] = (yx * zy - yy * zx) * inverse
  target[7] = (xy * zx - xx * zy) * inverse
  target[8] = (xx * yy - xy * yx) * inverse

  return target
}

/**
 * Internal: a row-major 3 × 3 times a vector (`source`), into `target` (which may be `source`).
 * @internal
 * @hot
 */
export const rotate = (rotation: number[], source: readonly number[], target: number[]): void => {
  const x = source[0]!
  const y = source[1]!
  const z = source[2]!

  target[0] = rotation[0]! * x + rotation[1]! * y + rotation[2]! * z
  target[1] = rotation[3]! * x + rotation[4]! * y + rotation[5]! * z
  target[2] = rotation[6]! * x + rotation[7]! * y + rotation[8]! * z
}

/**
 * Internal: a row-major 3 × 3's transpose times a vector (`source`), into `target` (which may be `source`).
 * @internal
 * @hot
 */
export const rotateTransposed = (rotation: number[], source: readonly number[], target: number[]): void => {
  const x = source[0]!
  const y = source[1]!
  const z = source[2]!

  target[0] = rotation[0]! * x + rotation[3]! * y + rotation[6]! * z
  target[1] = rotation[1]! * x + rotation[4]! * y + rotation[7]! * z
  target[2] = rotation[2]! * x + rotation[5]! * y + rotation[8]! * z
}

/**
 * Internal: a vector (`source`) scaled to unit length (left as it is at zero), into `target` (which may be `source`).
 * @internal
 * @hot
 */
export const normalize = (source: readonly number[], target: number[]): void => {
  const x = source[0]!
  const y = source[1]!
  const z = source[2]!
  const length = Math.sqrt(x * x + y * y + z * z) || 1

  target[0] = x / length
  target[1] = y / length
  target[2] = z / length
}

/**
 * Internal: the ground's axes at a point in the world (ECEF): its up, its north and its east (which has no z).
 * @internal
 */
export class GroundFrame {
  upX = 0
  upY = 0
  upZ = 0
  northX = 0
  northY = 0
  northZ = 0
  eastX = 0
  eastY = 0

  /**
   * Sets the axes at a longitude and latitude, in radians.
   * @hot
   */
  set(longitudeRadians: number, latitudeRadians: number): void {
    const cosineLongitude = Math.cos(longitudeRadians)
    const sineLongitude = Math.sin(longitudeRadians)
    const cosine = Math.cos(latitudeRadians)
    const sine = Math.sin(latitudeRadians)

    this.upX = cosine * cosineLongitude
    this.upY = cosine * sineLongitude
    this.upZ = sine
    this.northX = -sine * cosineLongitude
    this.northY = -sine * sineLongitude
    this.northZ = cosine
    this.eastX = -sineLongitude
    this.eastY = cosineLongitude
  }
}

/**
 * Internal: the unit vector at a compass heading (radians clockwise from north) on the plane square to `axis` (unit), into
 * `target`: the ground's north taken onto that plane, turned towards east.
 * @internal
 * @hot
 */
export const headingVector = (frame: GroundFrame, axis: readonly number[], heading: number, target: number[]): void => {
  const upX = axis[0]!
  const upY = axis[1]!
  const upZ = axis[2]!
  const along = frame.northX * upX + frame.northY * upY + frame.northZ * upZ
  let x = frame.northX - upX * along
  let y = frame.northY - upY * along
  let z = frame.northZ - upZ * along
  let length = Math.sqrt(x * x + y * y + z * z)

  if (length < 1e-6) {
    // Up along north (laid flat towards a pole): north's limit on the plane is the ground's down (leaning north) or up.
    const sign = along > 0 ? -1 : 1

    x = frame.upX * sign
    y = frame.upY * sign
    z = frame.upZ * sign
    length = 1
  }

  x /= length
  y /= length
  z /= length
  // East on the plane: north × up.
  const eastX = y * upZ - z * upY
  const eastY = z * upX - x * upZ
  const eastZ = x * upY - y * upX
  const cosine = Math.cos(heading)
  const sine = Math.sin(heading)

  target[0] = x * cosine + eastX * sine
  target[1] = y * cosine + eastY * sine
  target[2] = z * cosine + eastZ * sine
}
