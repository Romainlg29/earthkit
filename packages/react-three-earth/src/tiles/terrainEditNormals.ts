// Normals of a terrain mesh that edits moved, rebuilt from its surface triangles.
import type { BufferAttribute, BufferGeometry } from 'three'

/** What the triangle walks share. */
interface NormalRebuild {
  readonly index: BufferAttribute
  readonly positions: Float32Array
  /** For each vertex, the surface vertex above it (itself when it is one); null for a mesh without skirts. */
  readonly surfaceOf: Int32Array | null
  readonly touched: Uint8Array
  readonly sums: Float64Array
}

/**
 * Starts from the source normals and rebuilds those of moved vertices and their neighbours, from the area-weighted
 * normals of the surface triangles (the first group, or all without groups) around them. A triangle that reaches a skirt
 * vertex is left out: skirt walls keep their source normals and do not tilt the ones along the tile's edge.
 */
export const rebuildNormals = (geometry: BufferGeometry, sourceNormals: Float32Array, moved: Uint8Array, surfaceOf: Int32Array | null): void => {
  const normal = geometry.getAttribute('normal') as BufferAttribute
  const normals = normal.array as Float32Array
  const index = geometry.index

  normals.set(sourceNormals)
  normal.needsUpdate = true
  // Terrain meshes are always indexed (quantized mesh, raster-dem): without an index, normals stay the source's.
  if (index === null) return

  const group = geometry.groups[0]
  const start = group?.start ?? 0
  const end = Math.min(index.count, start + (group?.count ?? index.count))
  const rebuild: NormalRebuild = {
    index,
    positions: geometry.getAttribute('position').array as Float32Array,
    surfaceOf,
    touched: new Uint8Array(moved.length),
    sums: new Float64Array(moved.length * 3),
  }

  // Each changed vertex needs its whole fan of triangles, so the vertices are marked before any is summed.
  for (let corner = start; corner + 2 < end; corner += 3) touchMoved(rebuild, corner, moved)

  for (let corner = start; corner + 2 < end; corner += 3) addTriangle(rebuild, corner)

  for (let vertex = 0; vertex < moved.length; vertex++) if (rebuild.touched[vertex] === 1) writeNormal(rebuild.sums, normals, vertex)
}

/** @hot */
const isSkirtTriangle = ({ index, surfaceOf }: NormalRebuild, corner: number): boolean => {
  if (surfaceOf === null) return false

  const first = index.getX(corner)
  const second = index.getX(corner + 1)
  const third = index.getX(corner + 2)

  return surfaceOf[first] !== first || surfaceOf[second] !== second || surfaceOf[third] !== third
}

/** @hot */
const touchMoved = (rebuild: NormalRebuild, corner: number, moved: Uint8Array): void => {
  const { index, touched } = rebuild
  const first = index.getX(corner)
  const second = index.getX(corner + 1)
  const third = index.getX(corner + 2)

  if (moved[first] === 0 && moved[second] === 0 && moved[third] === 0) return

  if (isSkirtTriangle(rebuild, corner)) return

  touched[first] = 1
  touched[second] = 1
  touched[third] = 1
}

/** @hot */
const addTriangle = (rebuild: NormalRebuild, corner: number): void => {
  const { index, positions, touched, sums } = rebuild
  const first = index.getX(corner)
  const second = index.getX(corner + 1)
  const third = index.getX(corner + 2)

  if (touched[first] === 0 && touched[second] === 0 && touched[third] === 0) return

  if (isSkirtTriangle(rebuild, corner)) return

  const x = positions[first * 3]!
  const y = positions[first * 3 + 1]!
  const z = positions[first * 3 + 2]!
  const secondX = positions[second * 3]! - x
  const secondY = positions[second * 3 + 1]! - y
  const secondZ = positions[second * 3 + 2]! - z
  const thirdX = positions[third * 3]! - x
  const thirdY = positions[third * 3 + 1]! - y
  const thirdZ = positions[third * 3 + 2]! - z
  // Twice the triangle's area times its normal: larger triangles weigh more.
  const faceX = secondY * thirdZ - secondZ * thirdY
  const faceY = secondZ * thirdX - secondX * thirdZ
  const faceZ = secondX * thirdY - secondY * thirdX

  for (let offset = 0; offset < 3; offset++) {
    const vertex = index.getX(corner + offset) * 3

    sums[vertex] = sums[vertex]! + faceX
    sums[vertex + 1] = sums[vertex + 1]! + faceY
    sums[vertex + 2] = sums[vertex + 2]! + faceZ
  }
}

/** @hot */
const writeNormal = (sums: Float64Array, normals: Float32Array, vertex: number): void => {
  const offset = vertex * 3
  const x = sums[offset]!
  const y = sums[offset + 1]!
  const z = sums[offset + 2]!
  const length = Math.sqrt(x * x + y * y + z * z)

  if (length === 0) return

  // Keep the source normal's side: the index winding is the source's, so a face normal could point either way.
  const scale = (normals[offset]! * x + normals[offset + 1]! * y + normals[offset + 2]! * z >= 0 ? 1 : -1) / length

  normals[offset] = x * scale
  normals[offset + 1] = y * scale
  normals[offset + 2] = z * scale
}
