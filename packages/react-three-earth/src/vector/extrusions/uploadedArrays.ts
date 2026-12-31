import type { BufferAttribute, TypedArray } from 'three'
import type { Renderer } from 'three/webgpu'

/** What is read of three's backends, which their typings leave out: WebGPU keeps an attribute's `buffer`, WebGL its `bufferGPU`. */
interface AttributeBackend {
  has: (attribute: object) => boolean
  get: (attribute: object) => { buffer?: unknown; bufferGPU?: unknown }
}

const isUploaded = (backend: AttributeBackend, attribute: BufferAttribute): boolean => {
  if (!backend.has(attribute)) return false

  const { buffer, bufferGPU } = backend.get(attribute)

  return buffer !== undefined || bufferGPU !== undefined
}

/**
 * Lets go of the arrays of the attributes `renderer` has uploaded: it draws from their GPU buffers, and reads the array's
 * type alone (give the geometry its bounding sphere first). Never for an attribute written again, nor one another renderer will draw. Returns whether all are let go.
 *
 * @internal
 */
export const releaseUploadedArrays = (renderer: Renderer, attributes: readonly BufferAttribute[]): boolean => {
  const backend = renderer.backend as unknown as AttributeBackend
  let released = true

  for (const attribute of attributes) {
    const { array } = attribute

    if (array.length === 0) continue

    if (isUploaded(backend, attribute)) attribute.array = new (array.constructor as new (length: number) => TypedArray)(0)
    else released = false
  }

  return released
}
