import { earthCenteredToGeodetic, mercatorXToLongitude, mercatorYToLatitude, type GeodeticRadians } from '@earthkit/globe/geodesy'
import type { PluginFrame } from '@earthkit/globe/plugin'
import { Vector3 } from 'three'

const DEGREES = Math.PI / 180
const EQUATORIAL_RADIUS_METERS = 6_378_137
const POLAR_RADIUS_METERS = 6_356_752.314_245

/** The place seen at a point of the screen, written by `readScreenGround`. */
export interface ScreenGround {
  longitudeDegrees: number
  latitudeDegrees: number
  /** From the camera. */
  distanceMeters: number
}

/** Whose screen: a plugin's frame is one. */
export type ScreenView = Pick<PluginFrame, 'earth' | 'camera'>

const origin = new Vector3()
const direction = new Vector3()
const stretched = new Vector3()
const stretchedDirection = new Vector3()
const geodetic: GeodeticRadians = { longitude: 0, latitude: 0, heightMeters: 0 }

/** How far along a ray meets the ellipsoid, or NaN: the ellipsoid stretched into a unit sphere. @hot */
const ellipsoidDistance = (): number => {
  stretched.set(origin.x / EQUATORIAL_RADIUS_METERS, origin.y / EQUATORIAL_RADIUS_METERS, origin.z / POLAR_RADIUS_METERS)
  stretchedDirection.set(direction.x / EQUATORIAL_RADIUS_METERS, direction.y / EQUATORIAL_RADIUS_METERS, direction.z / POLAR_RADIUS_METERS)
  const squared = stretchedDirection.lengthSq()
  const half = stretched.dot(stretchedDirection)
  const discriminant = half * half - squared * (stretched.lengthSq() - 1)

  return discriminant < 0 ? Number.NaN : (-half - Math.sqrt(discriminant)) / squared
}

/**
 * The place on the ellipsoid (the map's plane in 2D) under a point of the screen in normalised device coordinates (-1 to
 * 1, y up), without the terrain: cheap enough for hundreds a frame. False where the sky shows.
 *
 * @hot
 *
 * @internal
 */
export const readScreenGround = ({ earth, camera }: ScreenView, x: number, y: number, target: ScreenGround): boolean => {
  const { view } = earth
  const flat = view.morph > 0.5

  origin.setFromMatrixPosition(camera.matrixWorld)
  direction.set(x, y, 0.5).unproject(camera)
  if (flat) {
    origin.applyMatrix4(view.earthToFlat)
    direction.applyMatrix4(view.earthToFlat)
  }

  direction.sub(origin).normalize()
  const distance = flat ? -origin.z / direction.z : ellipsoidDistance()

  if (!(distance > 0) || !Number.isFinite(distance)) return false

  origin.addScaledVector(direction, distance)
  if (flat) {
    geodetic.longitude = mercatorXToLongitude(origin.x)
    geodetic.latitude = mercatorYToLatitude(origin.y)
  } else earthCenteredToGeodetic(origin.x, origin.y, origin.z, geodetic)

  target.longitudeDegrees = geodetic.longitude / DEGREES
  target.latitudeDegrees = geodetic.latitude / DEGREES
  target.distanceMeters = distance

  // Above or below the map's own edge.
  return Math.abs(target.latitudeDegrees) <= (flat ? 85 : 90)
}
