import earcut from 'earcut'
import type { Position } from 'geojson'

import { unwrapLongitudeNear } from '../geometry/positions.js'
import type { LocalFrame, LocalPoint } from '../localFrame.js'
import { newellNormal, openRing } from '../mesh.js'
import { makeDelaunay } from './delaunay.js'
import { refineTriangles } from './refineTriangles.js'
import { addInnerPoints } from './solidInnerPoints.js'
import { FacePoints, type GeographicPoint, type PlaneBasis, type PreparedFace } from './solidTypes.js'
import type { TriangleSoup } from './TriangleSoup.js'

/**
 * Inner points of a level face are this many times the edge limit apart (and half that from its edges): few enough to
 * triangulate fast, and the triangles between them are well shaped, so splitting them to the limit adds few.
 */
const INNER_POINT_SPACING = 2
/**
 * Triangles are split until no edge is longer than this many times the limit. More than 1, so the split boundary
 * edges (at most the limit) are never split again: the faces sharing them stay joined.
 */
const REFINEMENT_SLACK = 1.5

/** The two ends of an edge, geographic and in the frame. */
export interface EdgeEnds {
  from: GeographicPoint
  to: GeographicPoint
  fromLocal: LocalPoint
  toLocal: LocalPoint
}

/**
 * A position in the frame's longitude unwrapping, with its height.
 *
 * @internal
 */
export const geographicPoint = (position: Position, frame: LocalFrame, heightOf: (position: Position) => number): GeographicPoint => {
  return [unwrapLongitudeNear(position[0]!, frame.longitudeDegrees), position[1]!, heightOf(position)]
}

/**
 * A face's rings as geographic and local points, or null when no ring has three points.
 *
 * @internal
 */
export const prepareFace = (rings: readonly Position[][], frame: LocalFrame, heightOf: (position: Position) => number): PreparedFace | null => {
  const geographic = rings.map(ring => openRing(ring).map(position => geographicPoint(position, frame, heightOf))).filter(ring => ring.length >= 3)

  if (geographic.length === 0) return null

  const local = geographic.map(ring => ring.map(([longitude, latitude, height]) => frame.toLocal(longitude, latitude, height)))

  return { rings: geographic, local, normal: newellNormal(local[0]!) }
}

/** Orders two points, so an edge is split from the same end in every face that shares it. */
const comparePoints = (first: GeographicPoint, second: GeographicPoint): number => {
  return first[0] - second[0] || first[1] - second[1] || first[2] - second[2]
}

/**
 * The points splitting an edge into pieces at most `maximumEdgeMeters` long across (measured level in the frame, so a
 * vertical edge is never split), from `from` towards `to`, without its ends. Interpolated from the smaller end, so the
 * faces sharing an edge, and its outline, get the very same points.
 *
 * @internal
 */
export const splitEdge = (ends: EdgeEnds, maximumEdgeMeters: number, frame: LocalFrame): Array<{ geographic: GeographicPoint; local: LocalPoint }> => {
  const { from, to, fromLocal, toLocal } = ends
  const pieces = Math.ceil(Math.hypot(toLocal[0] - fromLocal[0], toLocal[1] - fromLocal[1]) / maximumEdgeMeters - 1e-9)

  if (!(pieces > 1)) return []

  const forward = comparePoints(from, to) <= 0
  const [start, end] = forward ? [from, to] : [to, from]
  const points: Array<{ geographic: GeographicPoint; local: LocalPoint }> = []

  for (let piece = 1; piece < pieces; piece++) {
    const fraction = piece / pieces
    const geographic: GeographicPoint = [
      start[0] + (end[0] - start[0]) * fraction,
      start[1] + (end[1] - start[1]) * fraction,
      start[2] + (end[2] - start[2]) * fraction,
    ]

    points.push({ geographic, local: frame.toLocal(...geographic) })
  }

  return forward ? points : points.reverse()
}

const crossProduct = (left: LocalPoint, right: LocalPoint): LocalPoint => [
  left[1] * right[2] - left[2] * right[1],
  left[2] * right[0] - left[0] * right[2],
  left[0] * right[1] - left[1] * right[0],
]

const planeBasis = (normalVector: LocalPoint, length: number): PlaneBasis => {
  const normal: LocalPoint = [normalVector[0] / length, normalVector[1] / length, normalVector[2] / length]
  const axis: LocalPoint = Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]
  const raw = crossProduct(axis, normal)
  const rawLength = Math.hypot(...raw)
  const uAxis: LocalPoint = [raw[0] / rawLength, raw[1] / rawLength, raw[2] / rawLength]

  return { normal, uAxis, vAxis: crossProduct(normal, uAxis) }
}

/** The face's ring points, edges split, then the inner points of a mostly level face wider than the limit. */
const collectFacePoints = (face: PreparedFace, basis: PlaneBasis, frame: LocalFrame, maximumEdgeMeters: number): FacePoints => {
  const facePoints = new FacePoints(basis)

  for (let ringIndex = 0; ringIndex < face.rings.length; ringIndex++) {
    const ring = face.rings[ringIndex]!
    const local = face.local[ringIndex]!

    if (ringIndex > 0) facePoints.holes.push(facePoints.positions.length)

    facePoints.ringStarts.push(facePoints.positions.length)
    for (let index = 0; index < ring.length; index++) {
      const next = (index + 1) % ring.length

      facePoints.push(ring[index]!, local[index]!)
      for (const point of splitEdge({ from: ring[index]!, to: ring[next]!, fromLocal: local[index]!, toLocal: local[next]! }, maximumEdgeMeters, frame)) {
        facePoints.push(point.geographic, point.local)
      }
    }
  }

  facePoints.ringStarts.push(facePoints.positions.length)
  // A mostly level face wider than the limit gets inner points, so it bends with the Earth (a wall bends along its edges).
  if (Math.abs(basis.normal[2]) > 0.5) addInnerPoints(face, facePoints, frame, maximumEdgeMeters * INNER_POINT_SPACING)

  return facePoints
}

/** Counter-clockwise in the plane, so each triangle faces as the face does. */
const windCounterClockwise = (flat: readonly number[], indices: number[]): void => {
  for (let index = 0; index < indices.length; index += 3) {
    const first = indices[index]! * 2
    const second = indices[index + 1]! * 2
    const third = indices[index + 2]! * 2

    if ((flat[second]! - flat[first]!) * (flat[third + 1]! - flat[first + 1]!) - (flat[third]! - flat[first]!) * (flat[second + 1]! - flat[first + 1]!) < 0) {
      ;[indices[index + 1], indices[index + 2]] = [indices[index + 2]!, indices[index + 1]!]
    }
  }
}

/** Whether every corner turns the way the face's normal says. */
const isConvexQuad = (corners: readonly [LocalPoint, LocalPoint, LocalPoint, LocalPoint], normal: LocalPoint): boolean => {
  const [first, second, third, fourth] = corners

  for (const [previous, corner, next] of [
    [first, second, third],
    [second, third, fourth],
    [third, fourth, first],
    [fourth, first, second],
  ] as const) {
    const cross: LocalPoint = [
      (corner[1] - previous[1]) * (next[2] - corner[2]) - (corner[2] - previous[2]) * (next[1] - corner[1]),
      (corner[2] - previous[2]) * (next[0] - corner[0]) - (corner[0] - previous[0]) * (next[2] - corner[2]),
      (corner[0] - previous[0]) * (next[1] - corner[1]) - (corner[1] - previous[1]) * (next[0] - corner[0]),
    ]

    if (cross[0] * normal[0] + cross[1] * normal[1] + cross[2] * normal[2] <= 0) return false
  }

  return true
}

/** Whether every edge of the ring is within the limit, measured level. */
const edgesWithinLimit = (ring: readonly LocalPoint[], maximumEdgeMeters: number): boolean => {
  const limit = maximumEdgeMeters * maximumEdgeMeters

  for (let index = 0; index < ring.length; index++) {
    const from = ring[index]!
    const to = ring[(index + 1) % ring.length]!

    if ((from[0] - to[0]) ** 2 + (from[1] - to[1]) ** 2 > limit) return false
  }

  return true
}

/**
 * Adds a triangle, or a convex quad (split along its shorter diagonal), whose edges are all within the limit, without
 * triangulating it: most faces of a sphere, a box or a wall. Returns false for any other face.
 */
const addSmallFace = (soup: TriangleSoup, face: PreparedFace, maximumEdgeMeters: number): boolean => {
  if (face.local.length !== 1) return false

  const ring = face.local[0]!

  if (ring.length !== 3 && ring.length !== 4) return false

  if (!edgesWithinLimit(ring, maximumEdgeMeters)) return false

  // The exterior winds counter-clockwise around its own normal, so its corners go in as they are.
  if (ring.length === 3) {
    soup.triangle(ring[0]!, ring[1]!, ring[2]!)

    return true
  }

  const corners = ring as [LocalPoint, LocalPoint, LocalPoint, LocalPoint]

  if (!isConvexQuad(corners, face.normal)) return false

  const [first, second, third, fourth] = corners
  const firstDiagonal = (first[0] - third[0]) ** 2 + (first[1] - third[1]) ** 2 + (first[2] - third[2]) ** 2
  const secondDiagonal = (second[0] - fourth[0]) ** 2 + (second[1] - fourth[1]) ** 2 + (second[2] - fourth[2]) ** 2

  if (firstDiagonal <= secondDiagonal) {
    soup.triangle(first, second, third)
    soup.triangle(first, third, fourth)
  } else {
    soup.triangle(first, second, fourth)
    soup.triangle(second, third, fourth)
  }

  return true
}

/**
 * Adds one planar face to the soup, following the curve of the Earth with about as few triangles as it takes: its
 * edges split into pieces at most `maximumEdgeMeters` long, inner points on a grid twice that wide when it is mostly
 * level, triangulated in its own plane (made Delaunay, so no slivers), every triangle wound as the exterior ring, and
 * triangle edges still longer than 1.5 times the limit split (`refineTriangles`). Every face of a solid takes the same limit and splits
 * shared edges at the same points, so the surface never cracks.
 *
 * @internal
 */
export const addFace = (soup: TriangleSoup, face: PreparedFace, frame: LocalFrame, maximumEdgeMeters: number): void => {
  const length = Math.hypot(...face.normal)

  if (!(length > 1e-9)) return

  if (addSmallFace(soup, face, maximumEdgeMeters)) return

  const { positions, points, flat, holes } = collectFacePoints(face, planeBasis(face.normal, length), frame, maximumEdgeMeters)
  const indices = earcut(flat, holes.length > 0 ? holes : undefined, 2)

  windCounterClockwise(flat, indices)
  if (positions.length > 4) makeDelaunay(flat, indices)

  const triangles = refineTriangles({ positions, local: points, indices }, maximumEdgeMeters * REFINEMENT_SLACK, frame)

  for (let index = 0; index < triangles.length; index += 3) {
    soup.triangle(points[triangles[index]!]!, points[triangles[index + 1]!]!, points[triangles[index + 2]!]!)
  }
}
