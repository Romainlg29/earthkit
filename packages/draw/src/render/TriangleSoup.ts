import { BufferGeometry, Float32BufferAttribute } from 'three'

import type { LocalPoint } from '../localFrame.js'

/** Faces meeting at less than this angle are shaded smoothly across their edge (a cylinder's wall, a sphere). */
const SMOOTH_THRESHOLD_DEGREES = 30

/** Each triangle's unit normal and its area-weighted one, three numbers per triangle. */
interface FaceNormals {
  unit: Float64Array
  weighted: Float64Array
}

/** The corners at each position (to the millimetre), as groups linked through `nextInGroup`. */
interface CornerGroups {
  groupFirst: number[]
  nextInGroup: Int32Array
}

/** What smoothing a corner's normal reads, and the buffers it writes. */
interface Shading extends FaceNormals {
  cosine: number
  normals: Float32Array
  members: number[]
}

const faceNormals = (positions: readonly number[]): FaceNormals => {
  const triangles = positions.length / 9
  const unit = new Float64Array(triangles * 3)
  const weighted = new Float64Array(triangles * 3)

  for (let triangle = 0; triangle < triangles; triangle++) {
    const offset = triangle * 9
    const ux = positions[offset + 3]! - positions[offset]!
    const uy = positions[offset + 4]! - positions[offset + 1]!
    const uz = positions[offset + 5]! - positions[offset + 2]!
    const vx = positions[offset + 6]! - positions[offset]!
    const vy = positions[offset + 7]! - positions[offset + 1]!
    const vz = positions[offset + 8]! - positions[offset + 2]!
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const length = Math.hypot(nx, ny, nz)

    weighted[triangle * 3] = nx
    weighted[triangle * 3 + 1] = ny
    weighted[triangle * 3 + 2] = nz
    if (length > 0) {
      unit[triangle * 3] = nx / length
      unit[triangle * 3 + 1] = ny / length
      unit[triangle * 3 + 2] = nz / length
    }
  }

  return { unit, weighted }
}

const sameCorner = (quantized: Float64Array, first: number, second: number): boolean => {
  return (
    quantized[first * 3] === quantized[second * 3] &&
    quantized[first * 3 + 1] === quantized[second * 3 + 1] &&
    quantized[first * 3 + 2] === quantized[second * 3 + 2]
  )
}

const findGroup = (bucket: number | number[] | undefined, groupFirst: readonly number[], quantized: Float64Array, corner: number): number => {
  if (bucket === undefined) return -1

  for (const candidate of typeof bucket === 'number' ? [bucket] : bucket) {
    if (sameCorner(quantized, groupFirst[candidate]!, corner)) return candidate
  }

  return -1
}

const groupCorners = (positions: readonly number[]): CornerGroups => {
  const corners = positions.length / 3
  const quantized = new Float64Array(corners * 3)

  for (let index = 0; index < corners * 3; index++) quantized[index] = Math.round(positions[index]! * 1000)

  const groupFirst: number[] = []
  const nextInGroup = new Int32Array(corners).fill(-1)
  const groupsByHash = new Map<number, number | number[]>()

  for (let corner = 0; corner < corners; corner++) {
    const hash = quantized[corner * 3]! * 73_856_093 + quantized[corner * 3 + 1]! * 19_349_663 + quantized[corner * 3 + 2]! * 83_492_791
    const bucket = groupsByHash.get(hash)
    const group = findGroup(bucket, groupFirst, quantized, corner)

    if (group === -1) {
      const created = groupFirst.push(corner) - 1

      if (bucket === undefined) groupsByHash.set(hash, created)
      else groupsByHash.set(hash, typeof bucket === 'number' ? [bucket, created] : [...bucket, created])
    } else {
      const first = groupFirst[group]!

      nextInGroup[corner] = nextInGroup[first]!
      nextInGroup[first] = corner
    }
  }

  return { groupFirst, nextInGroup }
}

/** Writes the normal of one corner of `triangle`: the weighted sum of the group's triangles within the angle. */
const writeSmoothedNormal = (shading: Shading, corner: number, triangle: number): void => {
  const { unit, weighted, cosine, normals, members } = shading
  let x = 0
  let y = 0
  let z = 0

  for (const neighbour of members) {
    const alignment =
      unit[triangle * 3]! * unit[neighbour * 3]! + unit[triangle * 3 + 1]! * unit[neighbour * 3 + 1]! + unit[triangle * 3 + 2]! * unit[neighbour * 3 + 2]!

    if (neighbour !== triangle && alignment < cosine) continue

    x += weighted[neighbour * 3]!
    y += weighted[neighbour * 3 + 1]!
    z += weighted[neighbour * 3 + 2]!
  }

  const length = Math.hypot(x, y, z)

  normals[corner * 3] = length > 0 ? x / length : 0
  normals[corner * 3 + 1] = length > 0 ? y / length : 0
  normals[corner * 3 + 2] = length > 0 ? z / length : 1
}

const smoothNormals = (positions: readonly number[], { unit, weighted }: FaceNormals, { groupFirst, nextInGroup }: CornerGroups): Float32Array => {
  const normals = new Float32Array(positions.length)
  const shading: Shading = { unit, weighted, cosine: Math.cos((SMOOTH_THRESHOLD_DEGREES * Math.PI) / 180), normals, members: [] }
  const members = shading.members

  for (const first of groupFirst) {
    members.length = 0
    for (let corner = first; corner !== -1; corner = nextInGroup[corner]!) members.push(Math.floor(corner / 3))

    let index = 0

    for (let corner = first; corner !== -1; corner = nextInGroup[corner]!, index++) writeSmoothedNormal(shading, corner, members[index]!)
  }

  return normals
}

/**
 * Triangles as a flat list of local points (three per triangle).
 *
 * @internal
 */
export class TriangleSoup {
  readonly positions: number[] = []

  triangle(first: LocalPoint, second: LocalPoint, third: LocalPoint): void {
    this.positions.push(first[0], first[1], first[2], second[0], second[1], second[2], third[0], third[1], third[2])
  }

  /**
   * The geometry, with normals smoothed across edges where faces meet at less than 30° (a cylinder's wall, a sphere)
   * and sharp elsewhere (a box's edges).
   */
  toGeometry(): BufferGeometry {
    const positions = this.positions
    const normals = smoothNormals(positions, faceNormals(positions), groupCorners(positions))
    const geometry = new BufferGeometry()

    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
    geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3))

    return geometry
  }
}
