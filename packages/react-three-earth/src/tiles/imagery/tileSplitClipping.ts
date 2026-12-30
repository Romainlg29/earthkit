// oxlint-disable-next-line typescript/triple-slash-reference -- 3d-tiles-renderer ships no types for its sources; every package compiling this file needs them.
/// <reference path="./upstreamClipping.d.ts" />
// The split worker's clipping: `TileSplitClipper` on copies of a tile's meshes, the same arithmetic on the same numbers as on
// the main thread, so the children are the same to the last bit (`tileSplitWorker.test.ts`).
import { getMeshesCartographicRange } from '3d-tiles-renderer/src/three/plugins/images/overlays/utils.js'
import { Ellipsoid } from '3d-tiles-renderer/src/three/renderer/math/Ellipsoid.js'
import { BufferAttribute, BufferGeometry, InterleavedBuffer, InterleavedBufferAttribute, Material, Mesh, Vector3, type TypedArray } from 'three'

import { keptAttributes } from './clippedVertices.js'
import { keepsSplitAttribute, TileSplitClipper } from './TileSplitClipper.js'

/** One attribute of a mesh sent to the worker: a copy of its values, or a view into one of the mesh's interleaved buffers. */
export interface SplitAttributeData {
  name: string
  itemSize: number
  normalized: boolean
  /** A copy of its values, or null for a view into `buffers[buffer]` from `offset`. */
  array: TypedArray | null
  buffer: number
  offset: number
}

/** A mesh of the tile, as the worker rebuilds it: every attribute in the geometry's order (a cut vertex's merge reads them all). */
export interface SplitMeshData {
  matrixWorld: Float64Array
  index: TypedArray | null
  attributes: SplitAttributeData[]
  /** Copies of the geometry's interleaved buffers, and their strides. */
  buffers: TypedArray[]
  strides: number[]
}

/** A tile to split: its meshes and planes, and the ellipsoid its children's regions are found on. */
export interface TileSplitRequest {
  id: number
  /** Per plane: its direction's x, y and z, then its centre's. */
  planes: Float64Array
  /** The ellipsoid's radii, metres, when the tile has a region; else null (no region, or found on the main thread). */
  radii: Float64Array | null
  meshes: SplitMeshData[]
}

/** The children's geometry, child by child in upstream's permutation order, then mesh by mesh. */
export interface ClippedSplit {
  /** Per child and mesh: the piece's corners (none when the split leaves the mesh nothing on that side). */
  indices: TypedArray[]
  /** Per child, mesh and kept attribute, in the geometry's order: the piece's values. */
  attributes: TypedArray[]
  /** Per child: its region (6 numbers, upstream's order), or NaN when none was found. */
  regions: Float64Array
  /** Per child and mesh: the bounding box the region's reading left on the piece (minimum, maximum), or NaN. */
  boxes: Float64Array
}

/** The material the rebuilt meshes carry: the clip only reads geometry and world matrices. */
const placeholderMaterial = new Material()

const meshOf = (data: SplitMeshData): Mesh => {
  const geometry = new BufferGeometry()
  const buffers = data.buffers.map((array, index) => new InterleavedBuffer(array, data.strides[index]!))

  for (const { name, itemSize, normalized, array, buffer, offset } of data.attributes) {
    const attribute =
      array === null ? new InterleavedBufferAttribute(buffers[buffer]!, itemSize, offset, normalized) : new BufferAttribute(array, itemSize, normalized)

    geometry.setAttribute(name, attribute)
  }

  if (data.index !== null) geometry.setIndex(new BufferAttribute(data.index, 1))

  const mesh = new Mesh(geometry, placeholderMaterial)

  mesh.matrixWorld.fromArray(data.matrixWorld)

  return mesh
}

/** Six numbers not found: a region or a box. */
const UNKNOWN = [Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN]

/**
 * Clips a tile's meshes along its planes into the children upstream's `expandVirtualChildren` would make, with their regions.
 *
 * @internal
 */
export const clipSplitRequest = ({ planes, radii, meshes: meshData }: TileSplitRequest): ClippedSplit => {
  const meshes = meshData.map(data => meshOf(data))
  const names = meshes.map(mesh => keptAttributes(keepsSplitAttribute, mesh.geometry))
  const clipper = new TileSplitClipper()
  const ellipsoid = radii === null ? null : new Ellipsoid(radii[0]!, radii[1]!, radii[2]!)
  const indices: TypedArray[] = []
  const attributes: TypedArray[] = []
  const regions: number[] = []
  const boxes: number[] = []

  clipper.attributeList = keepsSplitAttribute

  for (let plane = 0; plane < planes.length; plane += 6) {
    clipper.addSplitPlane(
      new Vector3(planes[plane], planes[plane + 1], planes[plane + 2]),
      new Vector3(planes[plane + 3], planes[plane + 4], planes[plane + 5]),
    )
  }

  clipper.forEachSplitPermutation(() => {
    const pieces = meshes.map((mesh, index) => {
      const piece = clipper.clip(mesh)
      const { geometry } = piece

      indices.push(geometry.index!.array)
      for (const name of names[index]!) attributes.push(geometry.getAttribute(name).array as TypedArray)

      // As upstream's `clipObject` does: the piece takes the place of the mesh, whose world matrix it keeps.
      piece.matrixWorld.copy(mesh.matrixWorld)

      return piece
    })
    // Upstream drops the meshes a split leaves nothing of; a child with none is no child.
    const kept = pieces.filter(piece => piece.geometry.index!.count > 0)

    if (ellipsoid === null || kept.length === 0) regions.push(...UNKNOWN)
    else regions.push(...getMeshesCartographicRange(kept, ellipsoid).region)

    for (const { geometry } of pieces) {
      const box = geometry.boundingBox

      if (box === null) boxes.push(...UNKNOWN)
      else boxes.push(box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z)
    }
  })

  return { indices, attributes, regions: new Float64Array(regions), boxes: new Float64Array(boxes) }
}
