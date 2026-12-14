import type { MultiPolygon, Polygon, Position } from 'geojson'

import { translateFeature } from './editing.js'
import { altitudeRangeOf, featureCenter, liftFeature, rotateFeature, stretchFeature, tightestRectangleTurn } from './featureTransforms.js'
import { hasAltitude, mapGeometryPositions, storedPositions } from './geometry/positions.js'
import { LocalFrame, type LocalPoint } from './localFrame.js'
import { indexMesh, isClosedMesh, isMeshGeometry, newellNormal, openRing } from './mesh.js'
import { destination } from './shapes.js'
import type { DrawFeature, GroundHeight } from './types.js'

/**
 * The east, north and up axes: the default gizmo axes.
 *
 * @example
 * ```ts
 * import { WORLD_AXES } from '@earthkit/draw/geometry'
 * const [east, north, up] = WORLD_AXES
 * ```
 */
export const WORLD_AXES: readonly [LocalPoint, LocalPoint, LocalPoint] = Object.freeze([
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]) as readonly [LocalPoint, LocalPoint, LocalPoint]

/** A vector of unit length, or null for a zero vector. */
const unitVector = (vector: readonly number[]): LocalPoint | null => {
  const length = Math.hypot(vector[0]!, vector[1]!, vector[2]!)

  return length > 0 && Number.isFinite(length) ? [vector[0]! / length, vector[1]! / length, vector[2]! / length] : null
}

const cross = (left: LocalPoint, right: LocalPoint): LocalPoint => {
  return [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]]
}

const dot = (left: readonly number[], right: readonly number[]): number => {
  return left[0]! * right[0]! + left[1]! * right[1]! + left[2]! * right[2]!
}

/** Rodrigues' rotation matrix (row-major) for a turn around a unit axis, right-handed. */
const rotationMatrix = (unit: LocalPoint, angleDegrees: number): number[] => {
  const angle = (angleDegrees * Math.PI) / 180
  const cosine = Math.cos(angle)
  const sine = Math.sin(angle)
  const [x, y, z] = unit
  const k = 1 - cosine

  return [
    cosine + x * x * k,
    x * y * k - z * sine,
    x * z * k + y * sine,
    y * x * k + z * sine,
    cosine + y * y * k,
    y * z * k - x * sine,
    z * x * k - y * sine,
    z * y * k + x * sine,
    cosine + z * z * k,
  ]
}

/** Below this, an axis counts as vertical (no horizontal part) or horizontal (no vertical part). */
const AXIS_EPSILON = 1e-9

/** The terrain heights as a function. */
const groundFunction = (groundHeightMeters: number | GroundHeight): GroundHeight => {
  return typeof groundHeightMeters === 'number' ? () => groundHeightMeters : groundHeightMeters
}

/**
 * The feature moved by an offset in metres east, north and up. The vertical part is `liftFeature`: positions on the
 * terrain get an altitude, the terrain's height under them where they were (`groundHeightMeters`) plus `up`. The
 * horizontal part keeps each position's distance and bearing from the feature's center (`translateFeature`), and
 * altitudes.
 *
 * @example
 * ```ts
 * import { createRectangle, offsetFeature } from '@earthkit/draw/geometry'
 * const plot = { ...createRectangle([6.14, 46.2], 20, 30), id: 'plot' }
 * const moved = offsetFeature(plot, [10, 0, 5]) // 10 m east, 5 m up
 * ```
 */
export const offsetFeature = (
  feature: DrawFeature,
  [east, north, up]: readonly [number, number, number],
  groundHeightMeters: number | GroundHeight = 0,
): DrawFeature => {
  if (!Number.isFinite(east) || !Number.isFinite(north) || !Number.isFinite(up)) {
    throw new Error(`offsetFeature: the offset is ${east}, ${north}, ${up}; give finite metres.`)
  }

  // Lifted first, so the terrain is read under the positions as they were (a drag samples it once, at the press).
  const result = up === 0 ? feature : liftFeature(feature, up, groundHeightMeters)
  const horizontal = Math.hypot(east, north)

  if (horizontal === 0) return result

  const center = featureCenter(feature)

  return translateFeature(result, center, destination(center, horizontal, (Math.atan2(east, north) * 180) / Math.PI))
}

/** A turn of `angleDegrees` around `axis` (east, north, up) through `center` (longitude, latitude, altitude in metres). */
export interface AxisRotation {
  center: readonly number[]
  axis: readonly [number, number, number]
  angleDegrees: number
}

/** A scaling by `factor` along `axis` (east, north, up) through `center` (longitude, latitude, altitude in metres). */
export interface AxisScale {
  center: readonly number[]
  axis: readonly [number, number, number]
  factor: number
}

/**
 * The feature turned by `angleDegrees` around an axis through `center` (longitude, latitude, altitude in metres), the
 * axis in the center's east-north-up frame (`[1, 0, 0]` is east); counter-clockwise seen from its tip, the opposite of
 * `rotateFeature`'s heading around up. Around the vertical it is `rotateFeature` (altitudes kept, terrain positions
 * stay); around any other axis every position is turned exactly in that frame, and gets an altitude (those on the
 * terrain start from `groundHeightMeters`: one height, or a function).
 *
 * @example
 * ```ts
 * import { createRectangle, featureCenter, rotateFeatureAroundAxis } from '@earthkit/draw/geometry'
 * const box = { ...createRectangle([6.14, 46.2], 20, 30, { heightMeters: 10 }), id: 'box' }
 * const [longitude, latitude] = featureCenter(box)
 * const tilted = rotateFeatureAroundAxis(box, { center: [longitude, latitude, 0], axis: [1, 0, 0], angleDegrees: 15 }) // around the east axis
 * ```
 */
export const rotateFeatureAroundAxis = (
  feature: DrawFeature,
  { center, axis, angleDegrees }: AxisRotation,
  groundHeightMeters: number | GroundHeight = 0,
): DrawFeature => {
  if (!Number.isFinite(angleDegrees)) throw new Error(`rotateFeatureAroundAxis: angleDegrees is ${angleDegrees}; give a finite number of degrees.`)

  const unit = unitVector(axis)

  if (unit === null) throw new Error(`rotateFeatureAroundAxis: the axis ${axis.join(', ')} has no length; give an east, north, up direction such as [0, 0, 1].`)

  if (angleDegrees % 360 === 0) return feature

  if (Math.hypot(unit[0], unit[1]) < AXIS_EPSILON) return rotateFeature(feature, [center[0]!, center[1]!], unit[2] > 0 ? -angleDegrees : angleDegrees)

  const frame = new LocalFrame(center[0]!, center[1]!, center[2] ?? 0)
  const ground = groundFunction(groundHeightMeters)
  const matrix = rotationMatrix(unit, angleDegrees)

  return {
    ...feature,
    geometry: mapGeometryPositions(feature.geometry, position => {
      const altitude = hasAltitude(position) ? position[2]! : ground(position[0]!, position[1]!)
      const [east, north, up] = frame.toLocal(position[0]!, position[1]!, altitude)

      return frame.toGeographic(
        matrix[0]! * east + matrix[1]! * north + matrix[2]! * up,
        matrix[3]! * east + matrix[4]! * north + matrix[5]! * up,
        matrix[6]! * east + matrix[7]! * north + matrix[8]! * up,
      )
    }),
  }
}

/**
 * The feature scaled by `factor` along one axis through `center` (longitude, latitude, altitude in metres), the axis
 * in the center's east-north-up frame: each position's distance from the plane across the axis through the center is
 * multiplied, the other two kept. Along a horizontal axis it is `stretchFeature`: altitudes kept, draped positions stay
 * draped. Along the vertical, altitudes scale around the center's, footprint kept; along an oblique axis positions move
 * in the center's frame. Only those two give every position an altitude, from `groundHeightMeters` on the terrain.
 *
 * @example
 * ```ts
 * import { createRectangle, featureCenter, scaleFeatureAlongAxis } from '@earthkit/draw/geometry'
 * const box = { ...createRectangle([6.14, 46.2], 20, 30, { heightMeters: 10 }), id: 'box' }
 * const [longitude, latitude] = featureCenter(box)
 * const taller = scaleFeatureAlongAxis(box, { center: [longitude, latitude, 0], axis: [0, 0, 1], factor: 2 })
 * ```
 */
export const scaleFeatureAlongAxis = (
  feature: DrawFeature,
  { center, axis, factor }: AxisScale,
  groundHeightMeters: number | GroundHeight = 0,
): DrawFeature => {
  if (!(factor > 0) || !Number.isFinite(factor)) throw new Error(`scaleFeatureAlongAxis: factor is ${factor}; give a positive number.`)

  const unit = unitVector(axis)

  if (unit === null) throw new Error(`scaleFeatureAlongAxis: the axis ${axis.join(', ')} has no length; give an east, north, up direction such as [1, 0, 0].`)

  if (factor === 1 || feature.geometry.type === 'Point') return feature

  if (Math.abs(unit[2]) < AXIS_EPSILON) {
    // The frame's x axis (`across`) turned clockwise from east by the axis's angle counter-clockwise, negated.
    const rotationDegrees = (-Math.atan2(unit[1], unit[0]) * 180) / Math.PI

    return stretchFeature(feature, { center: [center[0]!, center[1]!], rotationDegrees }, 'across', { fixedMeters: 0, factor })
  }

  const ground = groundFunction(groundHeightMeters)

  if (Math.hypot(unit[0], unit[1]) < AXIS_EPSILON) {
    // Along the vertical: altitudes scale around the center's, the footprint stays.
    const pivot = center[2] ?? 0

    return {
      ...feature,
      geometry: mapGeometryPositions(feature.geometry, position => {
        const altitude = hasAltitude(position) ? position[2]! : ground(position[0]!, position[1]!)

        return [position[0]!, position[1]!, pivot + (altitude - pivot) * factor]
      }),
    }
  }

  const frame = new LocalFrame(center[0]!, center[1]!, center[2] ?? 0)
  const grow = factor - 1

  return {
    ...feature,
    geometry: mapGeometryPositions(feature.geometry, position => {
      const altitude = hasAltitude(position) ? position[2]! : ground(position[0]!, position[1]!)
      const local = frame.toLocal(position[0]!, position[1]!, altitude)
      const along = dot(local, unit) * grow

      return frame.toGeographic(local[0] + unit[0] * along, local[1] + unit[1] * along, local[2] + unit[2] * along)
    }),
  }
}

/** Normals within this angle (its cosine), either way, count as one direction of a feature's faces. */
const SAME_DIRECTION_COSINE = Math.cos((5 * Math.PI) / 180)
/** A closed mesh whose first face's direction covers less than this share of its area is curved (a sphere). */
const MINIMUM_FIRST_DIRECTION_SHARE = 0.1

interface FaceNormal {
  normal: LocalPoint
  area: number
}

/** The unit normal and area of each polygon of a feature in the air, from its exterior ring. */
const faceNormalsOf = (geometry: Polygon | MultiPolygon, toLocal: (position: Position) => LocalPoint): FaceNormal[] => {
  const faces: FaceNormal[] = []

  for (const polygon of geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates) {
    const ring = openRing(polygon[0] ?? [])

    if (ring.length < 3 || !ring.every(position => hasAltitude(position))) continue

    const normal = newellNormal(ring.map(position => toLocal(position)))
    const unit = unitVector(normal)

    if (unit !== null) faces.push({ normal: unit, area: Math.hypot(normal[0], normal[1], normal[2]) / 2 })
  }

  return faces
}

/** The first face's direction on a closed mesh with flat sides; the upward-facing normals' sum on a curved one. */
const closedMeshNormal = (faces: readonly FaceNormal[], first: FaceNormal): LocalPoint => {
  let total = 0
  let along = 0

  for (const face of faces) {
    total += face.area
    if (Math.abs(dot(face.normal, first.normal)) >= SAME_DIRECTION_COSINE) along += face.area
  }

  return along >= total * MINIMUM_FIRST_DIRECTION_SHARE ? first.normal : upwardNormal(faces)
}

/** The z axis of a polygon or mesh in the air; straight up without a face to follow. */
const faceAxis = (geometry: Polygon | MultiPolygon, toLocal: (position: Position) => LocalPoint): LocalPoint => {
  const faces = faceNormalsOf(geometry, toLocal)
  const mesh = isMeshGeometry(geometry) ? indexMesh(geometry) : null
  const first = faces[0]

  if (first === undefined) return [0, 0, 1]

  if (mesh !== null && isClosedMesh(mesh)) return closedMeshNormal(faces, first)

  if (mesh === null && faces.length === 1) return first.normal[2] < 0 ? [-first.normal[0], -first.normal[1], -first.normal[2]] : first.normal

  return upwardNormal(faces)
}

/**
 * A feature's own axes, for a gizmo in local space: three unit vectors in the east-north-up frame at its center, x, y
 * and z (right-handed). z is the outward normal of a closed flat-sided mesh's first face, a polygon in the air's normal
 * (facing up), the area-weighted sum of the upward normals of curved or open meshes, and straight up for everything
 * else. x and y are the edges of the smallest rectangle around the vertices seen along z (as `featureRotationDegrees`
 * finds on the ground), x the one closest to east; east and north when nearly as tight (a circle).
 *
 * @example
 * ```ts
 * import { createRectangle, featureAxes } from '@earthkit/draw/geometry'
 * const box = { ...createRectangle([6.14, 46.2], 20, 30, { heightMeters: 10 }), id: 'box' }
 * const [x, y, z] = featureAxes(box)
 * ```
 */
export const featureAxes = (feature: DrawFeature): [LocalPoint, LocalPoint, LocalPoint] => {
  const geometry = feature.geometry

  if (geometry.type === 'Point') {
    return [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]
  }

  const center = featureCenter(feature)
  const range = altitudeRangeOf(feature)
  const frame = new LocalFrame(center[0], center[1], range === null ? 0 : (range.minimumMeters + range.maximumMeters) / 2)
  const toLocal = (position: Position): LocalPoint =>
    frame.toLocal(position[0]!, position[1]!, hasAltitude(position) ? position[2]! : (range?.minimumMeters ?? 0))
  let z: LocalPoint = range !== null && (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') ? faceAxis(geometry, toLocal) : [0, 0, 1]

  // Level within a millionth: straight up, so turns around it keep features on the terrain there.
  if (Math.abs(z[0]) < 1e-6 && Math.abs(z[1]) < 1e-6 && z[2] > 0) z = [0, 0, 1]

  // A basis of the plane across z, from east (north when z lies along east).
  const eastInPlane = unitVector([1 - z[0] * z[0], -z[0] * z[1], -z[0] * z[2]]) ?? unitVector([-z[1] * z[0], 1 - z[1] * z[1], -z[1] * z[2]])!
  const northInPlane = cross(z, eastInPlane)
  const points = storedPositions(geometry).map(position => {
    const local = toLocal(position)

    return [dot(local, eastInPlane), dot(local, northInPlane)] as [number, number]
  })
  const turn = (tightestRectangleTurn(points) * Math.PI) / 180
  const x: LocalPoint = [
    Math.cos(turn) * eastInPlane[0] + Math.sin(turn) * northInPlane[0],
    Math.cos(turn) * eastInPlane[1] + Math.sin(turn) * northInPlane[1],
    Math.cos(turn) * eastInPlane[2] + Math.sin(turn) * northInPlane[2],
  ]
  // Without negative zeros, which compare unequal.
  const clean = (vector: LocalPoint): LocalPoint => [vector[0] + 0, vector[1] + 0, vector[2] + 0]

  return [clean(x), clean(cross(z, x)), clean(z)]
}

/** The area-weighted sum of the upward-facing normals, of unit length; straight up when none faces up. */
const upwardNormal = (faces: readonly FaceNormal[]): LocalPoint => {
  const sum: LocalPoint = [0, 0, 0]

  for (const { normal, area } of faces) {
    if (normal[2] <= 1e-9) continue

    sum[0] += normal[0] * area
    sum[1] += normal[1] * area
    sum[2] += normal[2] * area
  }

  return unitVector(sum) ?? [0, 0, 1]
}
