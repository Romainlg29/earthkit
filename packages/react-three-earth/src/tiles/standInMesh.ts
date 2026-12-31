import {
  BufferAttribute,
  BufferGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Matrix4,
  Mesh,
  type Material,
} from 'three'

import { padLayerAttributes } from './packedLayerAttributes.js'

/** Collapses a stand-in to a point: it compiles and binds like a tile, and covers no pixel. */
const ZERO_SCALE = new Matrix4().makeScale(0, 0, 0)

/** A mesh that draws nothing, added beside the tiles to compile a shader in the pass and pipeline state they are drawn with. */
export const createStandInMesh = (geometry: BufferGeometry, material: Material): Mesh => {
  const mesh = new Mesh(geometry, material)

  mesh.matrixAutoUpdate = false
  mesh.matrixWorldAutoUpdate = false
  mesh.matrixWorld.copy(ZERO_SCALE)
  mesh.frustumCulled = false
  mesh.raycast = () => {}

  return mesh
}

export const disposeStandInMesh = (mesh: Mesh): void => {
  mesh.removeFromParent()
  mesh.geometry.dispose()
  ;(mesh.material as Material).dispose()
}

/**
 * Three vertices of a tile's geometry, with its attributes' layout (what the pipeline depends on): the stand-in keeps
 * no reference to a tile that may unload meanwhile. Attributes that share an interleaved buffer share one in the copy.
 */
export const standInGeometry = (geometry: BufferGeometry, layerCount: number): BufferGeometry => {
  const copy = geometry instanceof InstancedBufferGeometry ? new InstancedBufferGeometry() : new BufferGeometry()
  const buffers = new Map<InterleavedBuffer, InterleavedBuffer>()
  let ownLayers = 0

  if (copy instanceof InstancedBufferGeometry) copy.instanceCount = 1

  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    // The layer UVs are packed into one buffer: packed again below, as the tiles' are.
    if (name.startsWith('layer_uv_')) {
      ownLayers++
      continue
    }

    copy.setAttribute(name, attribute instanceof BufferAttribute ? firstVertices(attribute) : firstInterleavedVertices(attribute, buffers))
  }

  // The layer UVs the tiles will have once they take the layer count (`ImageOverlayPlugin.takeWantedShaderLayers`).
  padLayerAttributes(copy, Math.max(layerCount, ownLayers))

  return copy
}

const firstVertices = (attribute: BufferAttribute): BufferAttribute => {
  const array = attribute.array.slice(0, attribute.itemSize * 3)

  return attribute instanceof InstancedBufferAttribute
    ? new InstancedBufferAttribute(array, attribute.itemSize, attribute.normalized, attribute.meshPerAttribute)
    : new BufferAttribute(array, attribute.itemSize, attribute.normalized)
}

/** An interleaved attribute on a copy of its buffer's first vertices, made once per buffer (`buffers`). */
const firstInterleavedVertices = (attribute: InterleavedBufferAttribute, buffers: Map<InterleavedBuffer, InterleavedBuffer>): InterleavedBufferAttribute => {
  const source = attribute.data
  let buffer = buffers.get(source)

  if (buffer === undefined) {
    buffer = new InterleavedBuffer(source.array.slice(0, source.stride * 3), source.stride)
    buffers.set(source, buffer)
  }

  return new InterleavedBufferAttribute(buffer, attribute.itemSize, attribute.offset, attribute.normalized)
}
