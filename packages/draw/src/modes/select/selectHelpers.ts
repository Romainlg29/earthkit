import type { Position } from 'geojson'

import { featureVertices } from '../../editing.js'
import { distanceToSegment, lowestAltitude, unwrapLongitudeNear } from '../../geometry/positions.js'
import type { LocalPoint } from '../../localFrame.js'
import { forEachFaceEdge, type IndexedMesh, isClosedMesh } from '../../mesh.js'
import type { DrawFeature, DrawPointerEvent, LongitudeLatitude } from '../../types.js'
import type { ElementScreens, FeatureElements, GizmoPlace, GroundReach, PickedElement, PointerPixels, Screen } from './selectShared.js'

/**
 * A gizmo axis's index from its letter.
 *
 * @internal
 */
export const axisIndex = (name: string): number => {
  return name === 'x' ? 0 : name === 'y' ? 1 : 2
}

/**
 * The signed angle in radians from one screen vector to another, between -π and π (clockwise positive, y down).
 *
 * @internal
 */
export const angleBetween = (fromX: number, fromY: number, toX: number, toY: number): number => {
  return Math.atan2(fromX * toY - fromY * toX, fromX * toX + fromY * toY)
}

/**
 * Whether two positions are the same, altitude included.
 *
 * @internal
 */
export const samePlace = (first: Position, second: Position): boolean => {
  return first[0] === second[0] && first[1] === second[1] && (first[2] ?? null) === (second[2] ?? null)
}

/**
 * One key for an edge either way round.
 *
 * @internal
 */
export const edgeKey = (from: number, to: number): string => {
  return from < to ? `${from}-${to}` : `${to}-${from}`
}

/**
 * Whether a press adds to what is picked (Shift), as in Blender.
 *
 * @internal
 */
export const isAdditive = (event: DrawPointerEvent): boolean => {
  return event.originalEvent?.shiftKey
}

/**
 * The dot product of two local points.
 *
 * @internal
 */
export const dot = (left: LocalPoint, right: LocalPoint): number => {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
}

/**
 * Whether a screen point lies inside a convex quad, whichever its winding.
 *
 * @internal
 */
export const insideConvex = (x: number, y: number, ring: readonly Screen[]): boolean => {
  let sign = 0

  for (let index = 0; index < ring.length; index++) {
    const current = ring[index]!
    const next = ring[(index + 1) % ring.length]!
    const cross = (next.x - current.x) * (y - current.y) - (next.y - current.y) * (x - current.x)

    if (cross === 0) continue

    if (sign === 0) sign = Math.sign(cross)
    else if (Math.sign(cross) !== sign) return false
  }

  return true
}

/**
 * The elements of an indexed mesh; its edges and whether it is closed taken from `sameFaces`, elements with the same faces.
 *
 * @internal
 */
export const elementsOfMesh = (mesh: IndexedMesh, sameFaces: FeatureElements | null = null): FeatureElements => {
  const heights = mesh.vertices.map(position => position[2] ?? 0)

  if (sameFaces !== null) {
    return {
      positions: mesh.vertices,
      heights,
      edges: sameFaces.edges,
      faces: mesh.faces,
      closed: sameFaces.closed,
      mesh,
      paths: null,
      faceEdges: sameFaces.faceEdges,
    }
  }

  // Each edge once (the smaller vertex first), and the edges of each face.
  const edges: Array<[number, number]> = []
  const edgeIndices = new Map<number, number>()
  const count = mesh.vertices.length
  const faceEdges = mesh.faces.map(face => {
    const list: number[] = []

    forEachFaceEdge(face, count, (from, to, key) => {
      let edge = edgeIndices.get(key)

      if (edge === undefined) {
        edge = edges.push(from < to ? [from, to] : [to, from]) - 1
        edgeIndices.set(key, edge)
      }

      list.push(edge)
    })

    return list
  })

  return { positions: mesh.vertices, heights, edges, faces: mesh.faces, closed: isClosedMesh(mesh), mesh, paths: null, faceEdges }
}

/**
 * Whether an element's vertices or face exist in some elements.
 *
 * @internal
 */
export const elementFits = (elements: FeatureElements, element: PickedElement): boolean => {
  if (element.kind === 'face') return element.index < elements.faces.length

  const count = elements.positions.length

  return element.kind === 'vertex' ? element.index < count : element.from < count && element.to < count
}

/**
 * A ring of an indexed mesh as positions, closed, each its own array.
 *
 * @internal
 */
export const closeIndexedRing = (vertices: readonly Position[], ring: readonly number[]): Position[] => {
  const positions = ring.map(index => [...vertices[index]!])

  if (positions.length > 0) positions.push([...positions[0]!])

  return positions
}

/**
 * Whether two elements are the same (both null too).
 *
 * @internal
 */
export const sameElement = (first: PickedElement | null, second: PickedElement | null): boolean => {
  if (first === null || second === null) return first === second

  if (first.kind === 'edge' && second.kind === 'edge') return first.from === second.from && first.to === second.to

  return first.kind === second.kind && (first as { index: number }).index === (second as { index: number }).index
}

/**
 * Whether a screen point lies inside a face drawn at screen pixels `x`, `y` (even-odd: inside its exterior, outside its holes).
 *
 * @internal
 */
export const insideScreenFace = (face: readonly number[][], screens: { x: Float64Array; y: Float64Array }, pointX: number, pointY: number): boolean => {
  const { x, y } = screens
  let inside = false

  for (const ring of face) {
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
      const ax = x[ring[index]!]!
      const ay = y[ring[index]!]!
      const bx = x[ring[previous]!]!
      const by = y[ring[previous]!]!

      if (Number.isNaN(ax) || Number.isNaN(bx)) return false

      if (ay > pointY !== by > pointY && pointX < ((bx - ax) * (pointY - ay)) / (by - ay) + ax) inside = !inside
    }
  }

  return inside
}

/** Degrees of longitude and latitude a step from a tap's ground position, to measure the screen around it. */
const REACH_STEP_DEGREES = 1e-4

/** The reach is measured on the screen's local linear map: doubled, it stays above the true one over the tolerance. */
const REACH_SAFETY = 2

/** Above this ratio of metres per pixel between two screen directions, the view is tilted (seen at a slant). */
const TILTED_ANISOTROPY = 1.3

/** Metres in a degree of latitude, near enough for reach on the ground. */
const METERS_PER_DEGREE = 111_320

/**
 * How far on the ground, in degrees of longitude and latitude, a tap reaches within its tolerance: the box around the
 * tolerance circle mapped back to the ground (through the screen's local linear map at the tap), with a margin, and
 * checked: each side of the box must project at least the tolerance away from the tap. Null (test every feature) on
 * the sky, where the map is seen edge-on, or near the horizon where the linear map underestimates the reach.
 *
 * @internal
 */
export const groundReachDegrees = (input: {
  ground: LongitudeLatitude
  screen: { x: number; y: number }
  tolerancePixels: number
  project: (position: Position) => { x: number; y: number } | null
}): GroundReach | null => {
  const [longitude, latitude] = input.ground

  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return null

  const latitudeStep = latitude > 0 ? -REACH_STEP_DEGREES : REACH_STEP_DEGREES
  const origin = input.project([longitude, latitude])
  const east = input.project([longitude + REACH_STEP_DEGREES, latitude])
  const north = input.project([longitude, latitude + latitudeStep])

  if (origin === null || east === null || north === null) return null

  // Screen pixels per degree east and north: the columns of the local linear map.
  const eastX = (east.x - origin.x) / REACH_STEP_DEGREES
  const eastY = (east.y - origin.y) / REACH_STEP_DEGREES
  const northX = (north.x - origin.x) / latitudeStep
  const northY = (north.y - origin.y) / latitudeStep
  const determinant = Math.abs(eastX * northY - eastY * northX)

  if (!(determinant > 1e-9)) return null

  const reachPixels = input.tolerancePixels * REACH_SAFETY
  // The inverse map's rows have lengths |north| / det and |east| / det: the half-widths of the tolerance circle's image.
  const latitudeDegrees = (reachPixels * Math.hypot(eastX, eastY)) / determinant
  // Over a pole, every longitude is within reach.
  const longitudeDegrees = Math.abs(latitude) + latitudeDegrees >= 90 ? 360 : (reachPixels * Math.hypot(northX, northY)) / determinant

  // Each side of the box projects at least the tolerance away, or the reach is not trusted.
  for (const [offsetLongitude, offsetLatitude] of [
    [longitudeDegrees, 0],
    [-longitudeDegrees, 0],
    [0, latitudeDegrees],
    [0, -latitudeDegrees],
  ] as const) {
    if (longitudeDegrees >= 360 && offsetLongitude !== 0) continue

    const side = input.project([longitude + offsetLongitude, Math.max(-90, Math.min(90, latitude + offsetLatitude))])

    if (side === null || Math.hypot(side.x - input.screen.x, side.y - input.screen.y) < input.tolerancePixels) return null
  }

  // Metres per pixel along the screen's two principal directions differ in a tilted view: the singular values of the
  // map from metres east and north to pixels.
  const metersEast = METERS_PER_DEGREE * Math.max(Math.cos((latitude * Math.PI) / 180), 1e-6)
  const eastScaleX = eastX / metersEast
  const northScaleX = northX / METERS_PER_DEGREE
  const eastScaleY = eastY / metersEast
  const northScaleY = northY / METERS_PER_DEGREE
  const sum = eastScaleX * eastScaleX + northScaleX * northScaleX + eastScaleY * eastScaleY + northScaleY * northScaleY
  const product = Math.abs(eastScaleX * northScaleY - northScaleX * eastScaleY)
  const spread = Math.sqrt(Math.max(sum * sum - 4 * product * product, 0))
  const largest = Math.sqrt((sum + spread) / 2)
  const smallest = Math.sqrt(Math.max((sum - spread) / 2, 0))

  return { longitudeDegrees, latitudeDegrees, tilted: !(smallest > 0) || largest / smallest > TILTED_ANISOTROPY }
}

/**
 * The vertex under the pointer: the nearest visible one within reach (pixels).
 *
 * @internal
 */
export const nearestVertex = (screens: ElementScreens, pointer: PointerPixels, reach: number): PickedElement | null => {
  const { x, y, visible } = screens
  let best = -1
  let bestDistance = reach

  for (let index = 0; index < x.length; index++) {
    if (visible[index] !== 1) continue

    const distance = Math.hypot(x[index]! - pointer.xPixels, y[index]! - pointer.yPixels)

    if (distance <= bestDistance) {
      best = index
      bestDistance = distance
    }
  }

  return best < 0 ? null : { kind: 'vertex', index: best }
}

const pointerPoint = { x: 0, y: 0 }
const edgeStart = { x: 0, y: 0 }
const edgeEnd = { x: 0, y: 0 }

/**
 * The edge under the pointer: the nearest visible one within reach (pixels).
 *
 * @internal
 */
export const nearestEdge = (elements: FeatureElements, screens: ElementScreens, pointer: PointerPixels, reach: number): PickedElement | null => {
  const { x, y, visibleEdges } = screens
  let best: [number, number] | null = null
  let bestDistance = reach

  pointerPoint.x = pointer.xPixels
  pointerPoint.y = pointer.yPixels

  for (let edgeIndex = 0; edgeIndex < elements.edges.length; edgeIndex++) {
    if (visibleEdges[edgeIndex] !== 1) continue

    const edge = elements.edges[edgeIndex]!
    const [from, to] = edge

    edgeStart.x = x[from]!
    edgeStart.y = y[from]!
    edgeEnd.x = x[to]!
    edgeEnd.y = y[to]!

    const distance = distanceToSegment(pointerPoint, edgeStart, edgeEnd)

    if (distance <= bestDistance) {
      best = edge
      bestDistance = distance
    }
  }

  return best === null ? null : { kind: 'edge', from: best[0], to: best[1] }
}

/**
 * The elements of a line or a polygon: its vertices in `featureVertices` order, the edges between them, and a polygon's
 * one face.
 *
 * @internal
 */
export const elementsOfPath = (feature: DrawFeature, polygon: boolean): FeatureElements => {
  const vertices = featureVertices(feature)
  const rings: number[][] = []

  vertices.forEach((vertex, index) => (rings[vertex.path.ring] ??= []).push(index))
  const edges: Array<[number, number]> = []

  for (const ring of rings) {
    const count = polygon ? ring.length : ring.length - 1

    for (let index = 0; index < count; index++) edges.push([ring[index]!, ring[(index + 1) % ring.length]!])
  }

  return {
    positions: vertices.map(vertex => vertex.position),
    heights: vertices.map(vertex => (vertex.position.length > 2 && Number.isFinite(vertex.position[2]) ? vertex.position[2]! : null)),
    edges,
    faces: polygon ? [rings] : [],
    closed: false,
    mesh: null,
    paths: vertices.map(vertex => vertex.path),
    faceEdges: polygon ? [edges.map((_edge, index) => index)] : [],
  }
}

/**
 * The signed area, doubled, of a ring of vertices at screen pixels `x`, `y`: negative when it winds clockwise on the
 * screen (y down), which is counter-clockwise seen from outside.
 *
 * @internal
 */
const screenArea = (ring: readonly number[], x: Float64Array, y: Float64Array): number => {
  let area = 0

  for (let index = 0; index < ring.length; index++) {
    const from = ring[index]!
    const to = ring[(index + 1) % ring.length]!

    area += x[from]! * y[to]! - x[to]! * y[from]!
  }

  return area
}

/**
 * Marks what can be picked on screen: a face turned to the camera (every face of an open mesh or a polygon), and the
 * vertices and edges of those on a closed mesh (everything on an open one).
 *
 * @internal
 */
export const markVisibility = (elements: FeatureElements, screens: ElementScreens): void => {
  const { x, y, visible, frontFaces, visibleEdges } = screens

  for (let faceIndex = 0; faceIndex < elements.faces.length; faceIndex++) {
    const face = elements.faces[faceIndex]!

    // Counter-clockwise seen from outside is clockwise on the screen (y down): a negative area.
    if (elements.closed && !(screenArea(face[0] ?? [], x, y) < 0)) continue

    frontFaces[faceIndex] = 1
    if (!elements.closed) continue

    for (const each of face) for (const index of each) visible[index] = 1

    for (const edge of elements.faceEdges[faceIndex] ?? []) visibleEdges[edge] = 1
  }

  if (!elements.closed) {
    visible.fill(1)
    visibleEdges.fill(1)
  }
}

/**
 * The middle of some of a feature's vertices, and whether the gizmo there stands on the terrain (a line or polygon
 * without altitudes). Vertices without an altitude stand at the lowest one when the feature has any.
 *
 * @internal
 */
export const pickedPlace = (feature: DrawFeature, elements: FeatureElements, indices: readonly number[]): GizmoPlace & { heightMeters: number } => {
  const lowest = elements.mesh === null ? lowestAltitude(feature.geometry) : null
  const first = elements.positions[indices[0]!]!
  let longitude = 0
  let latitude = 0
  let height = 0

  for (const index of indices) {
    const position = elements.positions[index]!

    longitude += unwrapLongitudeNear(position[0]!, first[0]!) / indices.length
    latitude += position[1]! / indices.length
    height += (elements.heights[index] ?? lowest ?? 0) / indices.length
  }

  return { center: [longitude, latitude], heightMeters: height, baseMeters: height, onTerrain: elements.mesh === null && lowest === null }
}
