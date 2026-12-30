// oxlint-disable-next-line typescript/triple-slash-reference -- 3d-tiles-renderer ships no types for its sources; every package compiling this file needs them.
/// <reference path="./upstreamClipping.d.ts" />
// The clipping loop `TileSplitClipper` and `QuantizedTileClipper` share: upstream's `getClippedData`, cutting only what a split crosses.
import type { ClipTriangle, GeometryClipper, SplitCallback } from '3d-tiles-renderer/src/three/plugins/utilities/GeometryClipper.js'
import { Vector3, type Mesh } from 'three'

import { addPieceCorner, addSourceCorner, type ClipState } from './clippedVertices.js'

/** A triangle's fate under the split operations, decided from its corners' values alone. */
const KEPT = 0
const DROPPED = 1
const CROSSING = 2

/** Split values farther than this from 0 keep their sign in every piece of a triangle (metres or uv in this library's splits). */
const ROUNDING_MARGIN = 1e-3

/** The barycentric coordinates of a triangle's first corner: a split callback given them reads that vertex alone. */
const FIRST_CORNER = new Vector3(1, 0, 0)
/** Upstream's names for a triangle's corners. */
const CORNERS = ['a', 'b', 'c'] as const
/** The source vertices of the triangle being clipped. */
const triangleVertices = new Int32Array(3)
/** The clipper `clipTriangles` runs for, read by `cornerValue` (four parameters at most). */
let clipperInUse: GeometryClipper | null = null

/** A split callback's value for every vertex of the mesh, into `target` from `row`: what it gives a triangle's corner. */
export const writeCallbackValues = (target: Float64Array, row: number, mesh: Mesh, callback: SplitCallback): void => {
  const { geometry, matrixWorld } = mesh
  const vertexCount = geometry.attributes.position!.count

  for (let vertex = 0; vertex < vertexCount; vertex++) target[row + vertex] = callback(geometry, vertex, vertex, vertex, FIRST_CORNER, matrixWorld)
}

/**
 * Whether the triangle is kept whole, dropped, or crossed by a split, as upstream's operations would find in turn. A
 * triangle a split crosses is still dropped when a later split leaves all of it on the far side, by more than rounding.
 */
const classify = (clipper: GeometryClipper, state: ClipState): number => {
  const { splitOperations } = clipper
  const { values, vertexCount } = state
  const i0 = triangleVertices[0]!
  const i1 = triangleVertices[1]!
  const i2 = triangleVertices[2]!
  let fate = KEPT

  for (let operation = 0; operation < splitOperations.length; operation++) {
    const row = operation * vertexCount
    const v0 = values[row + i0]!
    const v1 = values[row + i1]!
    const v2 = values[row + i2]!
    let positive: boolean

    if (v0 > 0 && v1 > 0 && v2 > 0) positive = true
    else if (v0 < 0 && v1 < 0 && v2 < 0) positive = false
    else {
      fate = CROSSING
      continue
    }

    if (positive === splitOperations[operation]!.keepPositive) continue

    // Its pieces are on this side too: upstream's own interpolation of them errs by far less than the margin.
    if (fate === KEPT || Math.min(Math.abs(v0), Math.abs(v1), Math.abs(v2)) > ROUNDING_MARGIN) return DROPPED
  }

  return fate
}

/**
 * A piece's corner under a split operation, as upstream's callback gives it: on a source vertex, the callback reads that
 * vertex alone (its other weights are 0), so the value taken once per vertex is the same number.
 */
const cornerValue = (state: ClipState, operation: number, { indices, barycoord }: ClipTriangle, corner: (typeof CORNERS)[number]): number => {
  const weights = barycoord[corner]
  const row = operation * state.vertexCount

  if (weights.x === 1 && weights.y === 0 && weights.z === 0) return state.values[row + indices.a]!

  if (weights.x === 0 && weights.y === 1 && weights.z === 0) return state.values[row + indices.b]!

  if (weights.x === 0 && weights.y === 0 && weights.z === 1) return state.values[row + indices.c]!

  return clipperInUse!.splitOperations[operation]!.callback(state.mesh.geometry, indices.a, indices.b, indices.c, weights, state.mesh.matrixWorld)
}

/** Upstream's `getClippedData` for one triangle: the pieces of it that each split keeps, deduplicated as upstream does. */
const clipCrossingTriangle = (clipper: GeometryClipper, state: ClipState): void => {
  const { trianglePool, splitOperations } = clipper
  let triangles: ClipTriangle[] = [trianglePool.get().initFromIndices(triangleVertices[0]!, triangleVertices[1]!, triangleVertices[2]!)]

  for (let operation = 0; operation < splitOperations.length; operation++) {
    const kept: ClipTriangle[] = []

    for (const triangle of triangles) {
      for (const corner of CORNERS) triangle.clipValues[corner] = cornerValue(state, operation, triangle, corner)

      clipper.splitTriangle(triangle, !splitOperations[operation]!.keepPositive, kept)
    }

    triangles = kept
  }

  for (const { indices, barycoord, clipValues } of triangles) {
    for (const corner of CORNERS) addPieceCorner(indices, barycoord[corner], clipValues[corner] === 0, state)
  }

  trianglePool.reset()
}

/** Clips the `count` corners from `start` (3 a triangle) into the state, in upstream's order. */
export const clipTriangles = (clipper: GeometryClipper, state: ClipState, start: number, count: number): void => {
  clipperInUse = clipper
  const index = state.mesh.geometry.index
  const corners = index === null ? null : index.array

  for (let corner = start; corner < start + count; corner += 3) {
    for (let offset = 0; offset < 3; offset++) triangleVertices[offset] = corners === null ? corner + offset : (corners[corner + offset] as number)

    const fate = classify(clipper, state)

    if (fate === KEPT) for (let offset = 0; offset < 3; offset++) addSourceCorner(triangleVertices[offset]!, state)
    else if (fate === CROSSING) clipCrossingTriangle(clipper, state)
  }

  clipperInUse = null
}
