import { BufferAttribute, InterleavedBuffer, InterleavedBufferAttribute, type BufferGeometry } from 'three'

/** The layer UVs of a geometry packed into one vertex buffer, and the attributes each slot was copied from. */
interface PackedLayers {
  buffer: InterleavedBuffer
  /** Per slot: the attribute it holds (upstream's), or null for an empty slot (zeros). */
  sources: Array<BufferAttribute | null>
}

const packedLayers = new WeakMap<BufferGeometry, PackedLayers>()

/**
 * Where upstream's layer UVs are once packed: their own arrays are let go, or the page would hold them twice. Upstream's
 * plugin only compares the attributes it made.
 */
const packedValues = new WeakMap<BufferAttribute, { buffer: InterleavedBuffer; offset: number }>()
const NO_VALUES = new Float32Array(0)

/** Whether the attribute is a slot of the geometry's packed layer UVs. */
const isPackedView = (attribute: unknown, packed: PackedLayers | undefined): boolean => {
  return packed !== undefined && attribute instanceof InterleavedBufferAttribute && attribute.data === packed.buffer
}

/**
 * Gives a tile geometry the layer UVs its shader reads past its own layers (empty slots, skipped in the shader): a tile
 * with fewer layers than the shared count would otherwise build a shader of its own, without them.
 *
 * The layer UVs share one vertex buffer (an interleaved one), whatever the layer count: WebGPU draws with 8 vertex buffers
 * at most and the terrain's own attributes take 4 (`flatPositions.ts` packs three in one), so one buffer per layer would
 * leave room for 4 layers only (the draw fails with a fifth). Repacks only when a slot's attribute changed.
 *
 * @internal
 */
export const padLayerAttributes = (geometry: BufferGeometry, layerCount: number): void => {
  if (layerCount === 0) return

  restoreWaitingLayers(geometry, layerCount)
  const packed = packedLayers.get(geometry)
  const sources: Array<BufferAttribute | null> = []
  let changed = packed === undefined || packed.sources.length !== layerCount

  for (let index = 0; index < layerCount; index++) {
    const attribute = geometry.getAttribute(`layer_uv_${index}`)
    const source = isPackedView(attribute, packed) ? (packed!.sources[index] ?? null) : attribute instanceof BufferAttribute ? attribute : null

    if (!changed && packed!.sources[index] !== source) changed = true

    sources.push(source)
  }

  if (!changed) return void setPackedViews(geometry, packed!, layerCount)

  const stride = layerCount * 3
  const array = packLayerSources(sources, geometry.getAttribute('position')?.count ?? 0, stride)
  const next: PackedLayers = { buffer: new InterleavedBuffer(array, stride), sources }

  sources.forEach((source, index) => {
    if (source === null) return

    packedValues.set(source, { buffer: next.buffer, offset: index * 3 })
    source.array = NO_VALUES
  })
  packedLayers.set(geometry, next)
  setPackedViews(geometry, next, layerCount)
  geometry.dispose()
}

/**
 * A layer past the slots waits for the shaders to take more of them, its attribute on the geometry as it is: one packed
 * before (another layer came below it) gets its values back.
 */
const restoreWaitingLayers = (geometry: BufferGeometry, layerCount: number): void => {
  for (let index = layerCount; ; index++) {
    const attribute = geometry.getAttribute(`layer_uv_${index}`)

    if (attribute === undefined) return

    const packed = attribute instanceof BufferAttribute ? packedValues.get(attribute) : undefined

    if (packed === undefined) continue

    const { array, stride } = packed.buffer
    const values = new Float32Array(attribute.count * 3)

    for (let value = 0; value < values.length; value++) values[value] = array[Math.floor(value / 3) * stride + packed.offset + (value % 3)]!

    ;(attribute as BufferAttribute).array = values
    packedValues.delete(attribute as BufferAttribute)
  }
}

/** The layer UVs of every slot side by side, `stride` floats per vertex; an empty slot's stay zero. */
const packLayerSources = (sources: Array<BufferAttribute | null>, vertexCount: number, stride: number): Float32Array => {
  const array = new Float32Array(vertexCount * stride)

  for (let index = 0; index < sources.length; index++) {
    const source = sources[index]

    if (source === null || source === undefined) continue

    const packed = packedValues.get(source)
    const values = packed?.buffer.array ?? source.array
    const valuesStride = packed?.buffer.stride ?? 3
    const valuesOffset = packed?.offset ?? 0
    const offset = index * 3
    const count = Math.min(vertexCount, source.count)

    for (let vertex = 0; vertex < count; vertex++) {
      const from = vertex * valuesStride + valuesOffset
      const to = vertex * stride + offset

      array[to] = values[from]!
      array[to + 1] = values[from + 1]!
      array[to + 2] = values[from + 2]!
    }
  }

  return array
}

const setPackedViews = (geometry: BufferGeometry, packed: PackedLayers, layerCount: number): void => {
  for (let index = 0; index < layerCount; index++) {
    const name = `layer_uv_${index}`
    const current = geometry.getAttribute(name)

    if (current instanceof InterleavedBufferAttribute && current.data === packed.buffer && current.offset === index * 3) continue

    geometry.setAttribute(name, new InterleavedBufferAttribute(packed.buffer, 3, index * 3))
  }
}

/**
 * Puts back the attributes the packed layer UVs were copied from (`padLayerAttributes`), so upstream finds its own and
 * leaves the geometry's buffers alone; the next `padLayerAttributes` packs again, copying only if a slot changed.
 *
 * @internal
 */
export const unpackLayerAttributes = (geometry: BufferGeometry): void => {
  const packed = packedLayers.get(geometry)

  if (packed === undefined) return

  packed.sources.forEach((source, index) => {
    const name = `layer_uv_${index}`

    if (!isPackedView(geometry.getAttribute(name), packed)) return

    if (source === null) geometry.deleteAttribute(name)
    else geometry.attributes[name] = source
  })
}
