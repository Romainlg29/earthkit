import { getEastNorthUpAxes } from '@earthkit/globe/nodes'
import { type Earth } from '@earthkit/globe'
import { earthCenteredToGeodetic, type GeodeticRadians } from '@earthkit/globe/geodesy'
import { Vector3, type Camera } from 'three'

/**
 * A position on the WGS84 ellipsoid: longitude and latitude in radians, height above the ellipsoid in metres.
 *
 * @example
 * ```ts
 * import { PerspectiveCamera } from 'three'
 * import { type Geodetic, geodeticFromCartesian } from '@earthkit/controls'
 * const camera = new PerspectiveCamera()
 * const here: Geodetic = { longitudeRadians: 0, latitudeRadians: 0, heightMeters: 0 }
 * geodeticFromCartesian(camera.position, here)
 * ```
 */
export interface Geodetic {
  longitudeRadians: number
  latitudeRadians: number
  heightMeters: number
}

const east = new Vector3()
const north = new Vector3()
const up = new Vector3()
const radians: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }
/** A camera just lifted reads a few nanometres low: it must not count as moved again, frame after frame. */
const HEIGHT_TOLERANCE_METERS = 1e-6

const scratch: Geodetic = { longitudeRadians: 0, latitudeRadians: 0, heightMeters: 0 }

/**
 * The longitude, latitude and height of an ECEF position (metres, the globe's scene frame), into `target`: Bowring's
 * formula, millimetre-exact near the ground. No allocation.
 *
 * @example
 * ```ts
 * import { PerspectiveCamera } from 'three'
 * import { geodeticFromCartesian } from '@earthkit/controls'
 * const camera = new PerspectiveCamera()
 * const geodetic = geodeticFromCartesian(camera.position)
 * console.log(geodetic.heightMeters)
 * ```
 */
export const geodeticFromCartesian = (position: Vector3, target?: Geodetic): Geodetic => {
  const output: Geodetic = target ?? { longitudeRadians: 0, latitudeRadians: 0, heightMeters: 0 }
  const { longitude, latitude, heightMeters } = earthCenteredToGeodetic(position.x, position.y, position.z, radians)

  output.longitudeRadians = longitude
  output.latitudeRadians = latitude
  output.heightMeters = heightMeters

  return output
}

/**
 * The height of the ground under an ECEF position, in metres above the ellipsoid: the terrain as drawn or a
 * tileset standing on it (`Earth.sampleGroundElevation`); null where no tile is loaded there.
 *
 * @example
 * ```ts
 * import { PerspectiveCamera } from 'three'
 * import { groundHeightMeters } from '@earthkit/controls'
 * const camera = new PerspectiveCamera()
 * const groundMeters = groundHeightMeters(earth, camera.position) // null where no tile is loaded
 * ```
 */
export const groundHeightMeters = (earth: Earth, position: Vector3): number | null => {
  geodeticFromCartesian(position, scratch)

  return earth.sampleGroundElevation(scratch.longitudeRadians, scratch.latitudeRadians)
}

/**
 * Lifts the camera along the local up so it stays `minimumHeightMeters` above the ground under it (the ellipsoid where
 * no tile is loaded). Returns true when it moved. Call it at the end of a controller's `update`.
 *
 * @example
 * ```ts
 * import { PerspectiveCamera } from 'three'
 * import { clampAboveTerrain } from '@earthkit/controls'
 * const camera = new PerspectiveCamera()
 * // At the end of a controller's update: keep the eyes 2 m above the ground.
 * clampAboveTerrain(earth, camera, 2)
 * ```
 */
export const clampAboveTerrain = (earth: Earth, camera: Camera, minimumHeightMeters: number): boolean => {
  geodeticFromCartesian(camera.position, scratch)
  // Null then also means "above every top", which must not read as ground at 0 for a camera below the ellipsoid.
  const belowMeters = scratch.heightMeters >= minimumHeightMeters ? scratch.heightMeters - minimumHeightMeters : undefined
  const ground = earth.sampleGroundElevation(scratch.longitudeRadians, scratch.latitudeRadians, belowMeters)
  const lowest = (ground ?? 0) + minimumHeightMeters

  if (scratch.heightMeters >= lowest - HEIGHT_TOLERANCE_METERS) return false

  getEastNorthUpAxes(camera.position, east, north, up)
  camera.position.addScaledVector(up, lowest - scratch.heightMeters)
  camera.updateMatrixWorld()

  return true
}
