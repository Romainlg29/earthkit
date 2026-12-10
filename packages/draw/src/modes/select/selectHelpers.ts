import type { Position } from 'geojson'

import type { LocalPoint } from '../../localFrame.js'
import { forEachFaceEdge, type IndexedMesh, isClosedMesh } from '../../mesh.js'
import type { DrawPointerEvent, LongitudeLatitude } from '../../types.js'
import type { FeatureElements, GroundReach, PickedElement, Screen } from './selectShared.js'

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
 * One key for an edge either way round.
 *
 * @internal
 */
export const samePlace = (a: Position, b: Position): boolean => {
  return a[0] === b[0] && a[1] === b[1] && (a[2] ?? null) === (b[2] ?? null)
}

/** XXXDOC
 *
 * @internal
 */
export const edgeKey = (a: number, b: number): string => {
  return a < b ? `${a}-${b}` : `${b}-${a}`
}

/**
 * Whether a press adds to what is picked (Shift), as in Blender.
 *
 * @internal
 */
export const isAdditive = (event: DrawPointerEvent): boolean => {
  return event.originalEvent?.shiftKey
}

/** XXXDOC
 *
 * @internal
 */
export const dot = (a: LocalPoint, b: LocalPoint): number => {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/**
 * Whether a screen point lies inside a convex quad, whichever its winding.
 *
 * @internal
 */
export const insideConvex = (x: number, y: number, ring: readonly Screen[]): boolean => {
  let sign = 0

  for (let index = 0; index < ring.length; index++) {
    const a = ring[index]!
    const b = ring[(index + 1) % ring.length]!
    const cross = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)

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

    forEachFaceEdge(face, count, (a, b, key) => {
      let edge = edgeIndices.get(key)

      if (edge === undefined) {
        edge = edges.push(a < b ? [a, b] : [b, a]) - 1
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
export const sameElement = (a: PickedElement | null, b: PickedElement | null): boolean => {
  if (a === null || b === null) return a === b

  if (a.kind === 'edge' && b.kind === 'edge') return a.from === b.from && a.to === b.to

  return a.kind === b.kind && (a as { index: number }).index === (b as { index: number }).index
}

/**
 * Whether a screen point lies inside a face drawn at screen pixels `x`, `y` (even-odd: inside its exterior, outside its holes).
 *
 * @internal
 */
export const insideScreenFace = (face: readonly number[][], x: Float64Array, y: Float64Array, pointX: number, pointY: number): boolean => {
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
export const REACH_STEP_DEGREES = 1e-4

/** The reach is measured on the screen's local linear map: doubled, it stays above the true one over the tolerance. */
export const REACH_SAFETY = 2

/** Above this ratio of metres per pixel between two screen directions, the view is tilted (seen at a slant). */
export const TILTED_ANISOTROPY = 1.3

/** XXXDOC */
export const METERS_PER_DEGREE = 111_320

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
  const a = eastX / metersEast
  const b = northX / METERS_PER_DEGREE
  const c = eastY / metersEast
  const d = northY / METERS_PER_DEGREE
  const sum = a * a + b * b + c * c + d * d
  const product = Math.abs(a * d - b * c)
  const spread = Math.sqrt(Math.max(sum * sum - 4 * product * product, 0))
  const largest = Math.sqrt((sum + spread) / 2)
  const smallest = Math.sqrt(Math.max((sum - spread) / 2, 0))

  return { longitudeDegrees, latitudeDegrees, tilted: !(smallest > 0) || largest / smallest > TILTED_ANISOTROPY }
}
