import { abs, dot, float, length, max, min, sqrt, vec2 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { WATER_INDEX_OF_REFRACTION } from './WaveMesh.js'

/** A direction or point with three components, in the wave plane's frame (x east, y north, z up). */
export interface PlaneVector {
  x: number
  y: number
  z: number
}

/**
 * The sun's angular diameter seen from under the water, radians: 0.53° in air, narrowed by refraction. Caustics blur by
 * it with the depth (a point of the seafloor sees the sun's whole disc through each focusing wave).
 */
export const SUN_ANGULAR_DIAMETER_IN_WATER_RADIANS = (0.53 * Math.PI) / 180 / WATER_INDEX_OF_REFRACTION
/**
 * The angle over which a point of the seafloor gathers the focused light, radians: the sun's disc widened by the light
 * the water scatters a few degrees forward (most of its scattering, Petzold 1972), and standing in for the short waves
 * that focus well above the seafloor, whose crossing rays wash out. Caustics blur with the depth by it: their cells grow
 * from centimetres in the swash to decimetres a few metres down.
 */
export const CAUSTIC_SPREAD_RADIANS = 0.05
/** The brightest a caustic gets, times the light on a flat surface's seafloor: the focus of the smoothed waves, bounded. */
export const CAUSTIC_MAXIMUM_GAIN = 4
/** Caustics fade out from this depth, metres: past it, scattering and the sun's disc smooth them away. */
export const CAUSTIC_FADE_START_METERS = 10
/** Below this depth no caustic is drawn, metres. */
export const CAUSTIC_FADE_END_METERS = 20
/** The refracted view ray is followed to the seafloor at most this far from straight down, as a tangent (56°). */
export const REFRACTION_MAXIMUM_TANGENT = 1.5
/** The seafloor seen through the water lies at most this far along the plane from the surface point, metres. */
export const REFRACTION_MAXIMUM_OFFSET_METERS = 10

/**
 * A unit `direction` from the air refracted into the water through a surface of unit `normal` (pointing up, out of the
 * water), into `target`: Snell's law with water's index of refraction, as GLSL's `refract`.
 * @example
 * import { refractIntoWater } from '@earthkit/water/physics'
 *
 * // A ray 30 degrees off vertical, entering a flat sea, bends towards the vertical.
 * const incoming = { x: Math.sin(Math.PI / 6), y: 0, z: -Math.cos(Math.PI / 6) }
 * const inWater = refractIntoWater(incoming, { x: 0, y: 0, z: 1 })
 */
export const refractIntoWater = (direction: PlaneVector, normal: PlaneVector, target: PlaneVector = { x: 0, y: 0, z: 0 }): PlaneVector => {
  const ratio = 1 / WATER_INDEX_OF_REFRACTION
  const cosine = -(direction.x * normal.x + direction.y * normal.y + direction.z * normal.z)
  const transmitted = Math.sqrt(Math.max(1 - ratio * ratio * (1 - cosine * cosine), 0))
  const along = ratio * cosine - transmitted

  target.x = ratio * direction.x + along * normal.x
  target.y = ratio * direction.y + along * normal.y
  target.z = ratio * direction.z + along * normal.z

  return target
}

/**
 * Where the seafloor seen through a surface point lies, from that point along the plane, metres (x east, y north): the
 * view ray (from the camera, opposite `toCamera`) refracted by the surface's `normal`, followed down `depthMeters`. A
 * single step on a flat seafloor (as Crest's and Unreal's single layer water): depth × tan of the refracted ray's angle,
 * along its way, at most `REFRACTION_MAXIMUM_TANGENT` and `REFRACTION_MAXIMUM_OFFSET_METERS`.
 * @example
 * import { refractedSeafloorOffset } from '@earthkit/water/physics'
 *
 * // Looking from 30 degrees off vertical at a flat sea 3 m deep: the seafloor seen lies this far east and north.
 * const toCamera = { x: 0.5, y: 0, z: Math.sqrt(0.75) }
 * const offset = refractedSeafloorOffset(toCamera, { x: 0, y: 0, z: 1 }, 3)
 */
export const refractedSeafloorOffset = (toCamera: PlaneVector, normal: PlaneVector, depthMeters: number): { x: number; y: number } => {
  const refracted = refractIntoWater({ x: -toCamera.x, y: -toCamera.y, z: -toCamera.z }, normal)
  const down = Math.max(-refracted.z, 1e-3)
  const tangent = Math.hypot(refracted.x, refracted.y) / down

  if (!(tangent > 1e-9) || !(depthMeters > 0)) return { x: 0, y: 0 }

  const distance = Math.min(Math.min(tangent, REFRACTION_MAXIMUM_TANGENT) * depthMeters, REFRACTION_MAXIMUM_OFFSET_METERS)
  const scale = distance / (tangent * down)

  return { x: refracted.x * scale, y: refracted.y * scale }
}

/**
 * Towards the sun from under a flat sea, unit, in the plane's frame: `sunInPlane` (towards the sun above the water, unit)
 * refracted by Snell's law, so steeper; its z is the cosine of the refracted angle. Into `target`.
 * @example
 * import { refractedSunDirection } from '@earthkit/water/physics'
 *
 * // The sun 45 degrees up in the east, as seen from under the water: steeper.
 * const sunInPlane = { x: Math.SQRT1_2, y: 0, z: Math.SQRT1_2 }
 * const sunInWater = refractedSunDirection(sunInPlane)
 */
export const refractedSunDirection = (sunInPlane: PlaneVector, target: PlaneVector = { x: 0, y: 0, z: 0 }): PlaneVector => {
  const ratio = 1 / WATER_INDEX_OF_REFRACTION

  target.x = sunInPlane.x * ratio
  target.y = sunInPlane.y * ratio
  target.z = Math.sqrt(Math.max(1 - target.x * target.x - target.y * target.y, 0))

  return target
}

/**
 * How strongly the waves focus sunlight on the seafloor, per metre of depth and per unit of the surface's curvature
 * (the Laplacian of its height, per metre): the Jacobian of the map from the surface to the seafloor along the refracted
 * rays is, to first order, `1 + focusing × depth × ∇²h`. A slope of the surface turns the refracted ray by
 * `(cos θt − cos θi / n) / cos θt` (Snell's law differentiated), and a turn shifts where it lands by the path's length
 * over cos θt, the path itself being depth / cos θt. Exact with the sun overhead (`1 − 1/n`, 0.25); for a low sun the
 * focusing differs along and across its azimuth (by `1 / cos θt` and not at all), and `(cos θt − cos θi / n) / cos² θt`
 * sits about at their mean, as it multiplies the isotropic ∇²h. 0 with the sun under the horizon.
 * @example
 * import { causticFocusingPerMeter } from '@earthkit/water/physics'
 *
 * // 0.25 with the sun overhead, 0 with the sun under the horizon.
 * const focusing = causticFocusingPerMeter({ x: 0, y: 0, z: 1 })
 */
export const causticFocusingPerMeter = (sunInPlane: PlaneVector): number => {
  if (!(sunInPlane.z > 0)) return 0

  const incidentCosine = Math.min(sunInPlane.z, 1)
  const refractedCosine = refractedSunDirection(sunInPlane, scratchRefracted).z

  return (refractedCosine - incidentCosine / WATER_INDEX_OF_REFRACTION) / (refractedCosine * refractedCosine)
}

/**
 * The sunlight focused on the seafloor by the waves, times what it would be under a flat surface: 1 / |Jacobian| of the
 * refracted rays' map from the surface to the seafloor, `1 + focusing × depth × ∇²h` to first order (a crest, curving
 * down, focuses like a lens; a trough spreads). At most `CAUSTIC_MAXIMUM_GAIN`, where the rays meet. `laplacianPerMeter`
 * is the surface's ∇²h where the sun's ray to this point of the seafloor crossed it.
 * @example
 * import { causticFocusingPerMeter, causticIntensity } from '@earthkit/water/physics'
 *
 * const focusing = causticFocusingPerMeter({ x: 0, y: 0, z: 1 })
 * // A crest (negative curvature) 3 m above the seafloor focuses the sunlight: brighter than a flat sea's 1.
 * const gain = causticIntensity(-0.02, 3, focusing)
 */
export const causticIntensity = (laplacianPerMeter: number, depthMeters: number, focusingPerMeter: number): number => {
  const jacobian = 1 + focusingPerMeter * Math.max(depthMeters, 0) * laplacianPerMeter

  return Math.min(1 / Math.max(Math.abs(jacobian), 1e-6), CAUSTIC_MAXIMUM_GAIN)
}

/**
 * Where the light that lands at a point of the seafloor crossed the surface, from that point along the plane, metres: a
 * ray through a surface of `slope` (east, north) lands focusing × depth × slope away, so one step back by the slope at
 * the landing point (first order). Reading the curvature there, not straight above, keeps the caustics' light: the
 * bright foci, gathered from wide stretches of the surface, are drawn narrow, and the seafloor's mean stays that of a
 * flat sea.
 * @example
 * import { causticFocusingPerMeter, causticSourceOffset } from '@earthkit/water/physics'
 *
 * const focusing = causticFocusingPerMeter({ x: 0, y: 0, z: 1 })
 * // Where, along the plane, the light that lands 3 m down crossed a surface sloping 0.05 to the east.
 * const source = causticSourceOffset({ x: 0.05, y: 0 }, 3, focusing)
 */
export const causticSourceOffset = (slope: { x: number; y: number }, depthMeters: number, focusingPerMeter: number): { x: number; y: number } => {
  const reach = focusingPerMeter * Math.max(depthMeters, 0)

  return { x: -reach * slope.x, y: -reach * slope.y }
}

/**
 * Internal. `refractedSeafloorOffset` on the GPU.
 * @example
 * // no-check
 * // Used by the sea's shading: refractedSeafloorOffsetNode(toCamera, normal, depthMeters) returns a vec2 node.
 */
export const refractedSeafloorOffsetNode = (toCamera: Node<'vec3'>, normal: Node<'vec3'>, depthMeters: Node<'float'>): Node<'vec2'> => {
  const ratio = 1 / WATER_INDEX_OF_REFRACTION
  const direction = toCamera.negate()
  const cosine = dot(direction, normal).negate()
  const transmitted = sqrt(
    max(
      float(1).sub(
        cosine
          .mul(cosine)
          .oneMinus()
          .mul(ratio * ratio),
      ),
      0,
    ),
  )
  const refracted = direction.mul(ratio).add(normal.mul(cosine.mul(ratio).sub(transmitted)))
  const down = max(refracted.z.negate(), 1e-3)
  const tangent = max(length(refracted.xy).div(down), 1e-9)
  const distance = min(min(tangent, REFRACTION_MAXIMUM_TANGENT).mul(max(depthMeters, 0)), REFRACTION_MAXIMUM_OFFSET_METERS)

  return vec2(refracted.xy).mul(distance.div(tangent.mul(down))) as unknown as Node<'vec2'>
}

/**
 * Internal. `causticIntensity` on the GPU.
 * @example
 * // no-check
 * // Used by the seafloor's shading: causticIntensityNode(laplacianPerMeter, depthMeters, focusingPerMeter) returns a float node.
 */
export const causticIntensityNode = (laplacianPerMeter: Node<'float'>, depthMeters: Node<'float'>, focusingPerMeter: Node<'float'>): Node<'float'> => {
  const jacobian = float(1).add(focusingPerMeter.mul(max(depthMeters, 0)).mul(laplacianPerMeter))

  return min(float(1).div(max(abs(jacobian), 1e-6)), CAUSTIC_MAXIMUM_GAIN) as unknown as Node<'float'>
}

const scratchRefracted: PlaneVector = { x: 0, y: 0, z: 0 }
