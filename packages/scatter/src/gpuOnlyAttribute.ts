import { StorageInstancedBufferAttribute, type WebGPURenderer } from 'three/webgpu'

type ArrayConstructor = Float32ArrayConstructor | Uint32ArrayConstructor

/** What is read of three's WebGPU backend, which its typings leave out. */
interface BufferBackend {
  device: GPUDevice
  get: (attribute: object) => { buffer?: GPUBuffer }
}

/**
 * Internal: a per-object buffer that only the GPU writes (it starts at zero). three uploads an attribute's array when it
 * makes its GPU buffer and keeps the array; here the GPU buffer is made first, so three finds it there and uploads
 * nothing, and the array holds one object, for its type alone. `dispose` frees the GPU buffer, as for any attribute.
 * @internal
 */
export const gpuOnlyAttribute = (
  renderer: WebGPURenderer,
  capacity: number,
  itemSize: number,
  Values: ArrayConstructor = Float32Array,
): StorageInstancedBufferAttribute => {
  const attribute = new StorageInstancedBufferAttribute(new Values(itemSize), itemSize)
  const backend = renderer.backend as unknown as BufferBackend

  ;(attribute as { count: number }).count = capacity
  // The usages three gives a storage attribute.
  backend.get(attribute).buffer = backend.device.createBuffer({
    label: 'ScatterCulled',
    size: capacity * itemSize * Values.BYTES_PER_ELEMENT,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  })
  // Freed even when three never bound it: until then, it does not listen for the attribute's disposal.
  attribute.addEventListener('dispose', () => backend.get(attribute).buffer?.destroy())

  return attribute
}
