import earcut from 'earcut'
import type { Position } from 'geojson'

import { unwrapLongitudeNear } from './geometry/positions.js'
import { LocalFrame, type LocalPoint } from './localFrame.js'
import { newellNormal, type IndexedMesh } from './mesh.js'

/**
 * Editing a mesh's elements, as Blender's edit mode does: moving vertices (and the edges and faces they make), pushing a
 * face along its normal, extruding a face. Each works on an `IndexedMesh` (`indexMesh`) and returns a new one whose
 * vertex indices and face indices are those of the input (new vertices and faces come after), so an element picked
 * before an edit is the same element after it. `meshFromIndexed` turns the result back into a `MultiPolygon`.
 */

/** Below this (metres), a face that was planar and is no longer gets split into triangles: 1 mm, or a millionth of its size. */
const PLANAR_TOLERANCE_METERS = 1e-3
const PLANAR_TOLERANCE_SHARE = 1e-6

/**
 * Faces whose area-weighted normals sum to less than this share of their area point every way (a box's top and bottom).
 *
 * @internal
 */
export const PARALLEL_NORMALS_SHARE = 1e-3
/** Neighbours closer than this to a face's plane (metres) do not limit how far it is pushed in: they lie beside it. */
const BESIDE_FACE_METERS = 1e-3

/** The faces using each vertex, per faces array (kept while edits leave the faces alone, as moves mostly do). */
const vertexFacesCache = new WeakMap<number[][][], number[][]>()

/** The indices of the faces using each vertex of a mesh, computed once per faces array. */
const meshVertexFaces = (mesh: IndexedMesh): readonly (readonly number[])[] => {
  let map = vertexFacesCache.get(mesh.faces)

  if (map === undefined || map.length < mesh.vertices.length) {
    map = Array.from({ length: mesh.vertices.length }, () => [] as number[])
    mesh.faces.forEach((face, faceIndex) => {
      for (const ring of face) {
        for (const index of ring) {
          const list = map![index]!

          if (list.at(-1) !== faceIndex) list.push(faceIndex)
        }
      }
    })
    vertexFacesCache.set(mesh.faces, map)
  }

  return map
}

/**
 * Each vertex index of a face once: its exterior ring, then its holes.
 *
 * @example
 * ```ts
 * import { indexMesh, prismMesh, meshFaceVertices } from '@earthkit/draw/geometry'
 * const mesh = indexMesh(prismMesh([[[0, 0], [0.0002, 0], [0.0002, 0.0002], [0, 0.0002]]], 0, 10))
 * const corners = meshFaceVertices(mesh, 0)
 * ```
 */
export const meshFaceVertices = (mesh: IndexedMesh, faceIndex: number): number[] => {
  const face = mesh.faces[faceIndex]

  if (face === undefined) throw new Error(`meshFaceVertices: the mesh has no face ${faceIndex}; give an index below ${mesh.faces.length}.`)

  return [...new Set(face.flat())]
}

/**
 * The east-north-up frame at the middle of some vertices of a mesh (the mean of their longitudes, unwrapped, latitudes
 * and altitudes): the frame element edits measure their offsets and normals in.
 *
 * @example
 * ```ts
 * import { indexMesh, prismMesh, meshElementFrame, meshFaceVertices } from '@earthkit/draw/geometry'
 * const mesh = indexMesh(prismMesh([[[0, 0], [0.0002, 0], [0.0002, 0.0002], [0, 0.0002]]], 0, 10))
 * const frame = meshElementFrame(mesh, meshFaceVertices(mesh, 0))
 * ```
 */
export const meshElementFrame = (mesh: IndexedMesh, vertexIndices: readonly number[]): LocalFrame => {
  if (vertexIndices.length === 0) throw new Error('meshElementFrame: give at least one vertex index.')

  const reference = mesh.vertices[vertexIndices[0]!]![0]!
  let longitude = 0
  let latitude = 0
  let altitude = 0

  for (const index of vertexIndices) {
    const position = mesh.vertices[index]!

    longitude += unwrapLongitudeNear(position[0]!, reference)
    latitude += position[1]!
    altitude += position[2] ?? 0
  }

  const count = vertexIndices.length

  return new LocalFrame(longitude / count, latitude / count, altitude / count)
}

const toLocal = (frame: LocalFrame, position: Position): LocalPoint => {
  return frame.toLocal(position[0]!, position[1]!, position[2] ?? 0)
}

/**
 * The outward unit normal of a face (its exterior ring counter-clockwise seen from outside, by the right-hand rule), in
 * `frame` (default: `meshElementFrame` of the face). [0, 0, 0] for a face without area.
 *
 * @example
 * ```ts
 * import { indexMesh, prismMesh, meshFaceNormal } from '@earthkit/draw/geometry'
 * const mesh = indexMesh(prismMesh([[[0, 0], [0.0002, 0], [0.0002, 0.0002], [0, 0.0002]]], 0, 10))
 * const [east, north, up] = meshFaceNormal(mesh, 0)
 * ```
 */
export const meshFaceNormal = (
  mesh: IndexedMesh,
  faceIndex: number,
  frame: LocalFrame = meshElementFrame(mesh, meshFaceVertices(mesh, faceIndex)),
): LocalPoint => {
  const ring = mesh.faces[faceIndex]?.[0] ?? []
  const normal = newellNormal(ring.map(index => toLocal(frame, mesh.vertices[index]!)))
  const length = Math.hypot(normal[0], normal[1], normal[2])

  return length > 0 ? [normal[0] / length, normal[1] / length, normal[2] / length] : [0, 0, 0]
}

/**
 * The area of a face in square metres (its exterior less its holes).
 *
 * @example
 * ```ts
 * import { indexMesh, prismMesh, meshFaceArea } from '@earthkit/draw/geometry'
 * const mesh = indexMesh(prismMesh([[[0, 0], [0.0002, 0], [0.0002, 0.0002], [0, 0.0002]]], 0, 10))
 * const squareMeters = meshFaceArea(mesh, 0)
 * ```
 */
export const meshFaceArea = (mesh: IndexedMesh, faceIndex: number): number => {
  const face = mesh.faces[faceIndex] ?? []
  const frame = meshElementFrame(mesh, meshFaceVertices(mesh, faceIndex))
  const normal = meshFaceNormal(mesh, faceIndex, frame)
  let area = 0

  face.forEach((ring, ringIndex) => {
    const ringNormal = newellNormal(ring.map(index => toLocal(frame, mesh.vertices[index]!)))
    const signed = (ringNormal[0] * normal[0] + ringNormal[1] * normal[1] + ringNormal[2] * normal[2]) / 2

    area += ringIndex === 0 ? Math.abs(signed) : -Math.abs(signed)
  })

  return Math.max(0, area)
}

/** The points of a face in a frame, ring by ring. */
const facePoints = (vertices: readonly Position[], face: readonly number[][], frame: LocalFrame): LocalPoint[][] => {
  return face.map(ring => ring.map(index => toLocal(frame, vertices[index]!)))
}

/** How far the points of a face stray from the plane through their exterior's middle across its normal, in metres. */
const planarityDeviation = (points: readonly LocalPoint[][]): number => {
  const exterior = points[0] ?? []
  const normal = newellNormal(exterior)
  const length = Math.hypot(normal[0], normal[1], normal[2])

  if (!(length > 0)) return 0

  const center = [0, 0, 0]

  for (const point of exterior) for (let axis = 0; axis < 3; axis++) center[axis]! += point[axis]! / exterior.length

  let deviation = 0

  for (const ring of points) {
    for (const point of ring) {
      const distance = Math.abs((point[0] - center[0]!) * normal[0] + (point[1] - center[1]!) * normal[1] + (point[2] - center[2]!) * normal[2]) / length

      if (distance > deviation) deviation = distance
    }
  }

  return deviation
}

/** The largest distance between the exterior points of a face, roughly: its bounding box's diagonal. */
const faceSize = (points: readonly LocalPoint[][]): number => {
  const minimum = [Infinity, Infinity, Infinity]
  const maximum = [-Infinity, -Infinity, -Infinity]

  for (const point of points[0] ?? []) {
    for (let axis = 0; axis < 3; axis++) {
      minimum[axis] = Math.min(minimum[axis]!, point[axis]!)
      maximum[axis] = Math.max(maximum[axis]!, point[axis]!)
    }
  }

  return Math.hypot(maximum[0]! - minimum[0]!, maximum[1]! - minimum[1]!, maximum[2]! - minimum[2]!)
}

/**
 * The triangles of a face (its holes left out), as vertex index triples wound like the face: counter-clockwise seen
 * from outside. Measured in `frame` (default: the face's own), across the face's normal.
 *
 * @example
 * ```ts
 * import { indexMesh, prismMesh, meshFaceTriangles } from '@earthkit/draw/geometry'
 * const mesh = indexMesh(prismMesh([[[0, 0], [0.0002, 0], [0.0002, 0.0002], [0, 0.0002]]], 0, 10))
 * const triangles = meshFaceTriangles(mesh, 0)
 * ```
 */
export const meshFaceTriangles = (mesh: IndexedMesh, faceIndex: number, frame?: LocalFrame): Array<[number, number, number]> => {
  const face = mesh.faces[faceIndex] ?? []

  return triangulateFace(mesh.vertices, face, frame ?? meshElementFrame(mesh, meshFaceVertices(mesh, faceIndex)))
}

const triangulateFace = (vertices: readonly Position[], face: readonly number[][], frame: LocalFrame): Array<[number, number, number]> => {
  const points = facePoints(vertices, face, frame)
  const normal = newellNormal(points[0] ?? [])
  const length = Math.hypot(normal[0], normal[1], normal[2])

  if (!(length > 0)) return []

  const unitNormal: LocalPoint = [normal[0] / length, normal[1] / length, normal[2] / length]
  // Two axes across the normal: the face seen along it.
  const helper: LocalPoint = Math.abs(unitNormal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]
  const uAxis = normalize(cross(helper, unitNormal))
  const vAxis = cross(unitNormal, uAxis)
  const flat: number[] = []
  const holes: number[] = []
  const indices: number[] = []

  points.forEach((ring, ringIndex) => {
    if (ringIndex > 0) holes.push(indices.length)

    ring.forEach((point, pointIndex) => {
      flat.push(dot(point, uAxis), dot(point, vAxis))
      indices.push(face[ringIndex]![pointIndex]!)
    })
  })
  const triangles = earcut(flat, holes.length > 0 ? holes : undefined, 2)
  const result: Array<[number, number, number]> = []
  const all = points.flat()

  for (let index = 0; index + 2 < triangles.length; index += 3) {
    const first = triangles[index]!
    const second = triangles[index + 1]!
    const third = triangles[index + 2]!
    // Wound like the face: its normal along the face's.
    const winding = dot(cross(subtract(all[second]!, all[first]!), subtract(all[third]!, all[first]!)), unitNormal)

    result.push(winding >= 0 ? [indices[first]!, indices[second]!, indices[third]!] : [indices[first]!, indices[third]!, indices[second]!])
  }

  return result
}

/**
 * The mesh with some vertices moved by `offset` (metres east, north and up in `frame`, by default `meshElementFrame` of
 * those vertices): moving a vertex shared by several faces moves it in each, so the faces stay joined. A face moved
 * whole stays planar; a face only partly moved that is no longer planar (a box's top with one corner raised) is split
 * into triangles, the first in its place and the others after the last face, so face indices hold. Vertex indices hold
 * too, and when no face is split the result shares the input's `faces` array. Only the faces using the moved vertices
 * are visited.
 *
 * @example
 * ```ts
 * import { indexMesh, prismMesh, moveMeshVertices, meshFaceVertices } from '@earthkit/draw/geometry'
 * const mesh = indexMesh(prismMesh([[[0, 0], [0.0002, 0], [0.0002, 0.0002], [0, 0.0002]]], 0, 10))
 * const shifted = moveMeshVertices(mesh, meshFaceVertices(mesh, 0), [0, 0, 2]) // 2 m up
 * ```
 */
export const moveMeshVertices = (
  mesh: IndexedMesh,
  vertexIndices: readonly number[],
  offset: readonly [number, number, number],
  frame?: LocalFrame,
): IndexedMesh => {
  checkMove(mesh, vertexIndices, offset)

  const moved = new Set(vertexIndices)

  if (moved.size === 0 || (offset[0] === 0 && offset[1] === 0 && offset[2] === 0)) return mesh

  const measure = frame ?? meshElementFrame(mesh, [...moved])
  const vertices = mesh.vertices.slice()

  for (const index of moved) {
    const local = toLocal(measure, vertices[index]!)

    vertices[index] = measure.toGeographic(local[0] + offset[0], local[1] + offset[1], local[2] + offset[2])
  }

  let faces = mesh.faces
  const extra: number[][][] = []

  for (const faceIndex of facesUsing(mesh, moved)) {
    const face = mesh.faces[faceIndex]!

    if (!movedPartly(face, moved)) continue

    const triangles = bentFaceTriangles(mesh.vertices, vertices, face, measure)

    if (triangles === null) continue

    if (faces === mesh.faces) faces = mesh.faces.slice()

    faces[faceIndex] = [triangles[0]!]
    for (const triangle of triangles.slice(1)) extra.push([triangle])
  }

  return { vertices, faces: extra.length > 0 ? [...faces, ...extra] : faces }
}

const checkMove = (mesh: IndexedMesh, vertexIndices: readonly number[], offset: readonly number[]): void => {
  if (!offset.every(value => Number.isFinite(value))) {
    throw new Error(`moveMeshVertices: the offset is ${offset.join(', ')}; give finite metres east, north and up.`)
  }

  for (const index of vertexIndices) {
    if (mesh.vertices[index] === undefined) throw new Error(`moveMeshVertices: the mesh has no vertex ${index}; give indices below ${mesh.vertices.length}.`)
  }
}

/** The indices of the faces using any of the vertices. */
const facesUsing = (mesh: IndexedMesh, vertexIndices: ReadonlySet<number>): Set<number> => {
  const touched = new Set<number>()
  const vertexFaces = meshVertexFaces(mesh)

  for (const index of vertexIndices) for (const faceIndex of vertexFaces[index]!) touched.add(faceIndex)

  return touched
}

/** Whether some of a face's vertices did not move: every face passed has at least one moved vertex (`facesUsing`). */
const movedPartly = (face: readonly number[][], moved: ReadonlySet<number>): boolean => {
  let count = 0
  let total = 0

  for (const ring of face) {
    for (const index of ring) {
      total++
      if (moved.has(index)) count++
    }
  }

  return count !== total
}

/** The triangles a face breaks into when moving some of its vertices bent it (it is no longer planar), or null when it stays. */
const bentFaceTriangles = (
  before: readonly Position[],
  after: readonly Position[],
  face: readonly number[][],
  measure: LocalFrame,
): Array<[number, number, number]> | null => {
  const pointsBefore = facePoints(before, face, measure)
  const pointsAfter = facePoints(after, face, measure)
  const tolerance = Math.max(PLANAR_TOLERANCE_METERS, faceSize(pointsAfter) * PLANAR_TOLERANCE_SHARE)

  if (planarityDeviation(pointsAfter) <= planarityDeviation(pointsBefore) + tolerance) return null

  const triangles = triangulateFace(after, face, measure)

  return triangles.length === 0 ? null : triangles
}

/** The vertices joined by an edge to a face's vertices, outside the face. */
const neighboursOfFace = (mesh: IndexedMesh, faceIndex: number): Set<number> => {
  const inFace = new Set(meshFaceVertices(mesh, faceIndex))
  const neighbours = new Set<number>()
  const faces = new Set<number>()
  const vertexFaces = meshVertexFaces(mesh)

  for (const index of inFace) for (const each of vertexFaces[index]!) faces.add(each)

  for (const each of faces) for (const ring of mesh.faces[each]!) addRingNeighbours(ring, inFace, neighbours)

  return neighbours
}

const addRingNeighbours = (ring: readonly number[], inFace: ReadonlySet<number>, neighbours: Set<number>): void => {
  for (let index = 0; index < ring.length; index++) {
    const from = ring[index]!
    const to = ring[(index + 1) % ring.length]!

    if (inFace.has(from) && !inFace.has(to)) neighbours.add(to)

    if (inFace.has(to) && !inFace.has(from)) neighbours.add(from)
  }
}

/**
 * The mesh with a face moved `distanceMeters` along its outward normal (negative: inwards): the faces around it stretch,
 * as a box grows when its top is pulled. Pushed in, the face stops `minimumGapMeters` short of the nearest vertex joined
 * to it behind it (a box's bottom), so the solid never turns inside out; already that close, it stays. Pulled out, it
 * goes the whole way.
 *
 * @example
 * ```ts
 * import { indexMesh, prismMesh, pushMeshFace } from '@earthkit/draw/geometry'
 * const mesh = indexMesh(prismMesh([[[0, 0], [0.0002, 0], [0.0002, 0.0002], [0, 0.0002]]], 0, 10))
 * const grown = pushMeshFace(mesh, 0, 5) // the face moves 5 m along its normal
 * ```
 */
export const pushMeshFace = (mesh: IndexedMesh, faceIndex: number, distanceMeters: number, minimumGapMeters = 0.01): IndexedMesh => {
  if (!Number.isFinite(distanceMeters)) throw new Error(`pushMeshFace: distanceMeters is ${distanceMeters}; give a finite number of metres.`)

  const indices = meshFaceVertices(mesh, faceIndex)
  const frame = meshElementFrame(mesh, indices)
  const normal = meshFaceNormal(mesh, faceIndex, frame)

  if (normal[0] === 0 && normal[1] === 0 && normal[2] === 0) return mesh

  const center = [0, 0, 0]

  for (const index of indices) {
    const point = toLocal(frame, mesh.vertices[index]!)

    for (let axis = 0; axis < 3; axis++) center[axis]! += point[axis]! / indices.length
  }

  let nearestBehind = -Infinity

  for (const index of neighboursOfFace(mesh, faceIndex)) {
    const point = toLocal(frame, mesh.vertices[index]!)
    const along = (point[0] - center[0]!) * normal[0] + (point[1] - center[1]!) * normal[1] + (point[2] - center[2]!) * normal[2]

    if (along < -BESIDE_FACE_METERS) nearestBehind = Math.max(nearestBehind, along)
  }

  // Only a push in is held back, never turned into a pull (a face already within the gap stays where it is).
  const distance =
    distanceMeters < 0 && Number.isFinite(nearestBehind) ? Math.max(distanceMeters, Math.min(0, nearestBehind + minimumGapMeters)) : distanceMeters

  if (distance === 0) return mesh

  return moveMeshVertices(mesh, indices, [normal[0] * distance, normal[1] * distance, normal[2] * distance], frame)
}

/**
 * The mesh with a face extruded `distanceMeters` along its outward normal (negative: into the solid), as Blender's
 * extrude: the face moves out on new vertices and a four-sided wall joins each of its edges to where it was, wound to
 * face outwards. The moved face keeps its index (pick it again to push it further); the walls come after the last
 * face, and the new vertices after the last vertex.
 *
 * @example
 * ```ts
 * import { indexMesh, prismMesh, extrudeMeshFace } from '@earthkit/draw/geometry'
 * const mesh = indexMesh(prismMesh([[[0, 0], [0.0002, 0], [0.0002, 0.0002], [0, 0.0002]]], 0, 10))
 * const extruded = extrudeMeshFace(mesh, 0, 5)
 * ```
 */
export const extrudeMeshFace = (mesh: IndexedMesh, faceIndex: number, distanceMeters: number): IndexedMesh => {
  if (!Number.isFinite(distanceMeters) || distanceMeters === 0) {
    throw new Error(`extrudeMeshFace: distanceMeters is ${distanceMeters}; give a finite number of metres other than 0 (negative extrudes inwards).`)
  }

  const indices = meshFaceVertices(mesh, faceIndex)
  const frame = meshElementFrame(mesh, indices)
  const normal = meshFaceNormal(mesh, faceIndex, frame)

  if (normal[0] === 0 && normal[1] === 0 && normal[2] === 0) {
    throw new Error(`extrudeMeshFace: face ${faceIndex} has no area; pick a face with three or more distinct vertices.`)
  }

  const vertices = mesh.vertices.slice()
  const copies = new Map<number, number>()

  for (const index of indices) {
    const local = toLocal(frame, mesh.vertices[index]!)

    copies.set(
      index,
      vertices.push(frame.toGeographic(local[0] + normal[0] * distanceMeters, local[1] + normal[1] * distanceMeters, local[2] + normal[2] * distanceMeters)) -
        1,
    )
  }

  const face = mesh.faces[faceIndex]!
  const faces = mesh.faces.slice()

  faces[faceIndex] = face.map(ring => ring.map(index => copies.get(index)!))
  // Along each edge (from to to, counter-clockwise seen from outside), then out: the wall faces away from the face's inside.
  for (const ring of face) {
    for (let index = 0; index < ring.length; index++) {
      const from = ring[index]!
      const to = ring[(index + 1) % ring.length]!

      faces.push([[from, to, copies.get(to)!, copies.get(from)!]])
    }
  }

  return { vertices, faces }
}

/**
 * The mesh with several faces extruded together `distanceMeters` along their mean outward normal (each face's weighted
 * by its area; negative: into the solid), as Blender's extrude region: the faces move out on new vertices as one piece,
 * and a four-sided wall joins each edge of the region's outline (an edge only one of them uses) to where it was, wound
 * to face outwards. Edges between two of the faces get no wall, and vertices inside the region move in place. The faces
 * keep their indices; the walls come after the last face, and the outline's new vertices after the last vertex. One face is `extrudeMeshFace`.
 *
 * @example
 * ```ts
 * import { indexMesh, prismMesh, extrudeMeshFaces } from '@earthkit/draw/geometry'
 * const mesh = indexMesh(prismMesh([[[0, 0], [0.0002, 0], [0.0002, 0.0002], [0, 0.0002]]], 0, 10))
 * const extruded = extrudeMeshFaces(mesh, [0, 1], 5)
 * ```
 */
export const extrudeMeshFaces = (mesh: IndexedMesh, faceIndices: readonly number[], distanceMeters: number): IndexedMesh => {
  if (!Number.isFinite(distanceMeters) || distanceMeters === 0) {
    throw new Error(`extrudeMeshFaces: distanceMeters is ${distanceMeters}; give a finite number of metres other than 0 (negative extrudes inwards).`)
  }

  const region = [...new Set(faceIndices)]

  if (region.length === 0) throw new Error('extrudeMeshFaces: give at least one face index.')

  if (region.length === 1) return extrudeMeshFace(mesh, region[0]!, distanceMeters)

  const indices = [...new Set(region.flatMap(faceIndex => meshFaceVertices(mesh, faceIndex)))]
  const frame = meshElementFrame(mesh, indices)
  const offset = regionOffset(mesh, region, frame, distanceMeters)
  const regionFaces = region.map(faceIndex => mesh.faces[faceIndex]!)
  // The region's directed edges: an edge whose reverse is in the region too lies between two of its faces.
  const directed = directedEdgeKeys(regionFaces)
  const { vertices, copies } = copyRegionVertices(mesh, indices, { frame, offset, outline: outlineVertices(directed) })
  const faces = mesh.faces.slice()

  for (const faceIndex of region) faces[faceIndex] = mesh.faces[faceIndex]!.map(ring => ring.map(index => copies.get(index)!))

  for (const face of regionFaces) {
    for (const ring of face) {
      for (let index = 0; index < ring.length; index++) {
        const from = ring[index]!
        const to = ring[(index + 1) % ring.length]!

        if (from === to || directed.has(`${to}>${from}`)) continue

        faces.push([[from, to, copies.get(to)!, copies.get(from)!]])
      }
    }
  }

  return { vertices, faces }
}

/** How far the region moves: along the mean of its faces' normals, each weighted by its area. */
const regionOffset = (mesh: IndexedMesh, region: readonly number[], frame: LocalFrame, distanceMeters: number): LocalPoint => {
  const sum: LocalPoint = [0, 0, 0]
  let totalArea = 0

  for (const faceIndex of region) {
    const normal = meshFaceNormal(mesh, faceIndex, frame)
    const area = meshFaceArea(mesh, faceIndex)

    totalArea += area
    for (let axis = 0; axis < 3; axis++) sum[axis] = sum[axis]! + normal[axis]! * area
  }

  const length = Math.hypot(sum[0], sum[1], sum[2])

  if (!(length > totalArea * PARALLEL_NORMALS_SHARE)) {
    throw new Error('extrudeMeshFaces: the faces point every way (their normals cancel out); extrude fewer of them, or one at a time.')
  }

  return [(sum[0] / length) * distanceMeters, (sum[1] / length) * distanceMeters, (sum[2] / length) * distanceMeters]
}

/** Each directed edge of the faces' rings, as `from>to`. */
const directedEdgeKeys = (faces: ReadonlyArray<readonly number[][]>): Set<string> => {
  const directed = new Set<string>()

  for (const face of faces) for (const ring of face) ring.forEach((from, index) => directed.add(`${from}>${ring[(index + 1) % ring.length]}`))

  return directed
}

/**
 * Vertices on the outline are copied (the walls join them to the copies); those inside the region (a sphere cap's
 * pole) move in place, as in Blender, so none is left unused.
 */
const outlineVertices = (directed: ReadonlySet<string>): Set<number> => {
  const outline = new Set<number>()

  for (const key of directed) {
    const [from, to] = key.split('>')

    if (!directed.has(`${to}>${from}`)) outline.add(Number(from)).add(Number(to))
  }

  return outline
}

/**
 * The mesh's vertices with the region's moved by the offset (copies for the outline's, the others in place), and each
 * region vertex's new index.
 */
const copyRegionVertices = (
  mesh: IndexedMesh,
  indices: readonly number[],
  { frame, offset, outline }: { frame: LocalFrame; offset: LocalPoint; outline: ReadonlySet<number> },
): { vertices: Position[]; copies: Map<number, number> } => {
  const vertices = mesh.vertices.slice()
  const copies = new Map<number, number>()

  for (const index of indices) {
    const local = toLocal(frame, mesh.vertices[index]!)
    const moved = frame.toGeographic(local[0] + offset[0], local[1] + offset[1], local[2] + offset[2])

    if (outline.has(index)) copies.set(index, vertices.push(moved) - 1)
    else {
      vertices[index] = moved
      copies.set(index, index)
    }
  }

  return { vertices, copies }
}

/**
 * The mesh with some edges extruded by `offset` (metres east, north and up in `frame`, by default `meshElementFrame` of
 * their vertices), as Blender's extrude of edges: their vertices are copied, moved by the offset, and a four-sided face
 * joins each edge to its copy (a parallelogram, so planar). The new face runs along the edge the other way from the face
 * already using it, so a wall's top edge extruded up continues the wall; an edge no face uses (a line's) runs from
 * its first vertex to its second. Returns the mesh and the copied edges, in the order given (the new vertices come after
 * the last vertex, the new faces after the last face).
 *
 * @example
 * ```ts
 * import { indexMesh, prismMesh, extrudeMeshEdges, meshEdges } from '@earthkit/draw/geometry'
 * const mesh = indexMesh(prismMesh([[[0, 0], [0.0002, 0], [0.0002, 0.0002], [0, 0.0002]]], 0, 10))
 * const result = extrudeMeshEdges(mesh, meshEdges(mesh).slice(0, 1), [0, 0, 3])
 * ```
 */
export const extrudeMeshEdges = (
  mesh: IndexedMesh,
  edges: ReadonlyArray<readonly [number, number]>,
  offset: readonly [number, number, number],
  frame?: LocalFrame,
): { mesh: IndexedMesh; edges: Array<[number, number]> } => {
  if (!offset.every(value => Number.isFinite(value)) || offset.every(value => value === 0)) {
    throw new Error(`extrudeMeshEdges: the offset is ${offset.join(', ')}; give finite metres east, north and up, not all 0.`)
  }

  for (const [from, to] of edges) {
    if (mesh.vertices[from] === undefined || mesh.vertices[to] === undefined || from === to) {
      throw new Error(`extrudeMeshEdges: ${from} to ${to} is no edge of the mesh; give two different vertex indices below ${mesh.vertices.length}.`)
    }
  }

  const indices = [...new Set(edges.flat())]

  if (indices.length === 0) return { mesh, edges: [] }

  const measure = frame ?? meshElementFrame(mesh, indices)
  const vertices = mesh.vertices.slice()
  const copies = new Map<number, number>()

  for (const index of indices) {
    const local = toLocal(measure, mesh.vertices[index]!)

    copies.set(index, vertices.push(measure.toGeographic(local[0] + offset[0], local[1] + offset[1], local[2] + offset[2])) - 1)
  }

  const directed = directedEdgeKeys(mesh.faces)
  const faces = mesh.faces.slice()
  const copied: Array<[number, number]> = []

  for (const edge of edges) {
    // Against the face that uses it: a face running from to to takes the new one running to to from.
    const [from, to] = directed.has(`${edge[0]}>${edge[1]}`) ? [edge[1], edge[0]] : [edge[0], edge[1]]

    faces.push([[from, to, copies.get(to)!, copies.get(from)!]])
    copied.push([copies.get(edge[0])!, copies.get(edge[1])!])
  }

  return { mesh: { vertices, faces }, edges: copied }
}

const cross = (left: LocalPoint, right: LocalPoint): LocalPoint => {
  return [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]]
}

const dot = (left: LocalPoint, right: LocalPoint): number => {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
}

const subtract = (left: LocalPoint, right: LocalPoint): LocalPoint => {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]]
}

const normalize = (vector: LocalPoint): LocalPoint => {
  const length = Math.hypot(vector[0], vector[1], vector[2])

  return [vector[0] / length, vector[1] / length, vector[2] / length]
}
