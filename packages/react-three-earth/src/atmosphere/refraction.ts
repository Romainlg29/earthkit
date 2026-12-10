import { asin, clamp, exp, float, max, tan } from 'three/tsl'
import type { Node } from 'three/webgpu'

/** Scale height of the air's density, in kilometres: refraction falls with the pressure above the observer. */
const REFRACTION_SCALE_HEIGHT_KILOMETERS = 8.4
/** Bennett's formula grows fast below the horizon (and diverges at -4.4°): apparent elevations are clamped to this, in degrees. */
const LOWEST_APPARENT_ELEVATION_DEGREES = -1

/**
 * How far the air lifts a body seen at an apparent elevation, in radians: Bennett's formula (1982), 0.57° at the
 * horizon, 0.1° at 10°, nothing at the zenith, for 1010 hPa and 10 °C at sea level, scaled by the air's density at the
 * observer's altitude. An approximation for observers near the ground: from high up, rays grazing the limb are bent
 * more than this, and from orbit they get none here.
 *
 * @example
 * ```ts
 * import { getRefractionRadians } from '@earthkit/globe/atmosphere'
 *
 * // The sun touching the horizon is 0.57° (0.01 rad) lower than it looks.
 * const liftRadians = getRefractionRadians(0)
 * ```
 */
export const getRefractionRadians = (apparentElevationRadians: number, altitudeKilometers = 0): number => {
  const degrees = Math.max((apparentElevationRadians * 180) / Math.PI, LOWEST_APPARENT_ELEVATION_DEGREES)
  const arcminutes = 1 / Math.tan(((degrees + 7.31 / (degrees + 4.4)) * Math.PI) / 180)

  return (Math.max(arcminutes, 0) / 60) * (Math.PI / 180) * Math.exp(-Math.max(altitudeKilometers, 0) / REFRACTION_SCALE_HEIGHT_KILOMETERS)
}

/**
 * The true direction of what is seen along `apparentDirection`: turned down towards the horizon by the refraction (see
 * `getRefractionRadians`), in shaders. Apply it to view rays before testing them against the sun's or the Moon's true
 * direction: their disks then rise early, set late and flatten near the horizon as they do. A small rotation, never an
 * elevation round trip, so directions near the zenith keep their precision.
 *
 * @param apparentDirection Unit view direction, world axes.
 * @param up The observer's vertical (the ellipsoid's normal), world axes.
 * @param altitudeKilometers The observer's altitude.
 *
 * @example
 * ```ts
 * import { removeRefraction } from '@earthkit/globe/atmosphere'
 * import { float, vec3 } from 'three/tsl'
 *
 * const apparentDirection = vec3(1, 0, 0.05).normalize()
 * const up = vec3(0, 0, 1)
 * const trueDirection = removeRefraction(apparentDirection, up, float(0))
 * ```
 */
export const removeRefraction = (apparentDirection: Node<'vec3'>, up: Node<'vec3'>, altitudeKilometers: Node<'float'>): Node<'vec3'> => {
  const elevationSine = clamp(apparentDirection.dot(up), -1, 1).toConst()
  const degrees = max(asin(elevationSine).mul(180 / Math.PI), LOWEST_APPARENT_ELEVATION_DEGREES)
  const arcminutes = max(float(1).div(tan(degrees.add(float(7.31).div(degrees.add(4.4))).mul(Math.PI / 180))), 0)
  const refraction = arcminutes
    .mul(Math.PI / 180 / 60)
    .mul(exp(max(altitudeKilometers, 0).div(-REFRACTION_SCALE_HEIGHT_KILOMETERS)))
    .toConst()
  // The unit vector towards the zenith within the vertical plane of the ray; the rotation by `refraction` goes against it.
  const towardsZenith = up.sub(apparentDirection.mul(elevationSine))
  const towardsZenithUnit = towardsZenith.div(max(towardsZenith.length(), 1e-6))

  return apparentDirection.mul(refraction.cos()).sub(towardsZenithUnit.mul(refraction.sin())).normalize()
}
