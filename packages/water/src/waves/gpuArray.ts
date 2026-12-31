import { instancedArray } from 'three/tsl'
import type { StorageBufferNode } from 'three/webgpu'

/** Components per element of the types used here. */
const COMPONENTS = { float: 1, uint: 1, vec2: 2, vec4: 4 } as const

/** The largest zeros a `gpuArray` uploads from, as long as one is in use. */
let zeros: WeakRef<ArrayBuffer> | null = null

const zerosOf = (byteLength: number): ArrayBuffer => {
  const shared = zeros?.deref()

  if (shared !== undefined && shared.byteLength >= byteLength) return shared

  const grown = new ArrayBuffer(byteLength)

  zeros = new WeakRef(grown)

  return grown
}

/**
 * A storage buffer that only the GPU writes, starting at zero. Three uploads an array when it makes a buffer and keeps
 * it on the page as long as the buffer: all of these share one, so never write to `value.array` (use `instancedArray`).
 *
 * @internal
 */
export const gpuArray = <Type extends keyof typeof COMPONENTS>(count: number, type: Type): StorageBufferNode<Type> => {
  const length = count * COMPONENTS[type]
  const buffer = zerosOf(length * Float32Array.BYTES_PER_ELEMENT)
  const array = type === 'uint' ? new Uint32Array(buffer, 0, length) : new Float32Array(buffer, 0, length)

  // Its typings pair each array type with its own element types.
  return (instancedArray as (array: Float32Array | Uint32Array, type: string) => unknown)(array, type) as StorageBufferNode<Type>
}
