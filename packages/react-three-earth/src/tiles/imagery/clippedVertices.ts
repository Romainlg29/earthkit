// The vertices and corners `TileSplitClipper` writes, in buffers its clips share (one runs at a time, on the main thread).
// oxlint-disable-next-line typescript/triple-slash-reference -- 3d-tiles-renderer ships no types for its sources; every package compiling this file needs them.
/// <reference path="./upstreamClipping.d.ts" />
import type { ClippedData, ClipTriangle } from '3d-tiles-renderer/src/three/plugins/utilities/GeometryClipper.js'
import { BufferAttribute, BufferGeometry, type InterleavedBufferAttribute, type Mesh, type TypedArray, type Vector3 } from 'three'

type SourceAttribute = BufferAttribute | InterleavedBufferAttribute
/** A typed array, or the plain array upstream's `getClippedData` fills. */
type Writable = Record<number, number>

/** What one clip reads and writes as it goes. */
export interface ClipState {
  mesh: Mesh
  /** The mesh's split values: one row of `vertexCount` per split operation. */
  values: Float64Array
  vertexCount: number
  vertices: number
  corners: number
  interpolatedCount: number
  /** Vertices a cut made, by a hash of their rounded attributes: the last of them with it (`hashedNext` chains the rest). */
  hashedVertices: Map<number, number>
  hashedCount: number
  /** Per attribute upstream keeps, by name: the interpolated vertices' values. */
  interpolated: Map<string, number[]>
}

/** Upstream's `hashVertex` quantization. */
const HASH_SCALE = 1e5
/** FNV-1a over a corner's rounded components. */
const FNV_OFFSET = 0x811c9dc5 | 0
const FNV_PRIME = 0x01000193

/** Per attribute of the clipped geometry, 4 components: one interpolated corner (`readCorner`). */
let cornerValues = new Float64Array(64)
/** The corner's components as upstream's `hashVertex` rounds them, `cornerKeyLength` of them. */
let cornerKey = new Int32Array(64)
let cornerKeyLength = 0
/** Per vertex a cut made: its rounded components, the previous one with the same hash (or -1), and its output index. */
let hashedKeys = new Int32Array(256)
let hashedNext = new Int32Array(64)
let hashedOutput = new Int32Array(64)
/** Per source vertex: its output vertex, or -1. */
let remap = new Int32Array(0)
/** Per output vertex: its source vertex, or `-1 - k` for the k-th interpolated one. */
let outputSources = new Int32Array(0)
/** Per output vertex: 1 when it was on a cut when first added (upstream's `vertexIsClipped`). */
let outputClipped = new Uint8Array(0)
let outputIndex = new Uint32Array(0)

const grown = <Numbers extends Float64Array | Int32Array | Uint32Array | Uint8Array>(array: Numbers, length: number): Numbers => {
  if (array.length >= length) return array

  const copy = new (array.constructor as new (length: number) => Numbers)(Math.max(length, array.length * 2))

  copy.set(array)

  return copy
}

/** Attributes upstream renormalizes after interpolating, copied vertices included. */
const isDirection = (name: string): boolean => name === 'normal' || name === 'tangent' || name === 'bitangent'

/** Whether a component reads straight from the attribute's array: what `getX` and the others return, without their calls. */
export const isPlain = (attribute: SourceAttribute): attribute is BufferAttribute => attribute instanceof BufferAttribute && !attribute.normalized

const readComponent = (attribute: SourceAttribute, vertex: number, component: number): number => {
  if (component === 0) return attribute.getX(vertex)

  if (component === 1) return attribute.getY(vertex)

  if (component === 2) return attribute.getZ(vertex)

  return attribute.getW(vertex)
}

/** The attributes upstream's clipper copies into the pieces, in its order. */
export const keptAttributes = (attributeList: ((name: string) => boolean) | string[] | null, geometry: BufferGeometry): string[] => {
  const names: string[] = []

  for (const name in geometry.attributes) {
    if (typeof attributeList === 'function' && !attributeList(name)) continue

    if (Array.isArray(attributeList) && !attributeList.includes(name)) continue

    names.push(name)
  }

  return names
}

/** Whether these buffers reproduce upstream's clip of the geometry; otherwise upstream clips it. */
export const canClip = (geometry: BufferGeometry, names: string[]): boolean => {
  const { index } = geometry
  const count = index === null ? geometry.attributes.position!.count : index.count

  if (!names.includes('position') || count % 3 !== 0) return false

  if (index !== null && (index.normalized || index.itemSize !== 1)) return false

  return names.every(name => {
    const { itemSize } = geometry.getAttribute(name)

    return itemSize >= 1 && itemSize <= 4
  })
}

/** A clip of a mesh with `cornerCount` corners (3 a triangle), keeping the attributes `names`. */
export const startClip = (mesh: Mesh, values: Float64Array, names: string[], cornerCount: number): ClipState => {
  const vertexCount = mesh.geometry.attributes.position!.count

  remap = grown(remap, vertexCount)
  outputSources = grown(outputSources, vertexCount + 256)
  outputClipped = grown(outputClipped, vertexCount + 256)
  outputIndex = grown(outputIndex, cornerCount + 256)
  remap.fill(-1, 0, vertexCount)

  return {
    mesh,
    values,
    vertexCount,
    vertices: 0,
    corners: 0,
    interpolatedCount: 0,
    hashedVertices: new Map(),
    hashedCount: 0,
    interpolated: new Map(names.map(name => [name, []])),
  }
}

const addCorner = (vertex: number, state: ClipState): void => {
  outputIndex = grown(outputIndex, state.corners + 1)
  outputIndex[state.corners++] = vertex
}

/** Adds an output vertex: a source vertex's index, or `-1 - k` for the k-th interpolated one. Returns its output index. */
const addVertex = (source: number, clipped: boolean, state: ClipState): number => {
  outputSources = grown(outputSources, state.vertices + 1)
  outputClipped = grown(outputClipped, state.vertices + 1)
  outputSources[state.vertices] = source
  outputClipped[state.vertices] = clipped ? 1 : 0

  return state.vertices++
}

/** A corner on a source vertex, shared with every triangle that uses it. */
export const addSourceCorner = (vertex: number, state: ClipState): void => {
  let output = remap[vertex]!

  if (output === -1) {
    // A triangle kept whole has no corner on a cut.
    output = addVertex(vertex, false, state)
    remap[vertex] = output
  }

  addCorner(output, state)
}

/** Whether the k-th vertex a cut made has `cornerKey` for its key. */
const matchesCornerKey = (hashed: number): boolean => {
  const from = hashed * cornerKeyLength

  for (let component = 0; component < cornerKeyLength; component++) if (hashedKeys[from + component] !== cornerKey[component]) return false

  return true
}

/** The output index of the vertex a cut made with `cornerKey` for its key, or -1. */
const findHashed = (state: ClipState, hash: number): number => {
  let hashed = state.hashedVertices.get(hash) ?? -1

  while (hashed !== -1) {
    if (matchesCornerKey(hashed)) return hashedOutput[hashed]!

    hashed = hashedNext[hashed]!
  }

  return -1
}

/** Records a vertex a cut made, with `cornerKey` for its key. */
const addHashed = (state: ClipState, hash: number, output: number): void => {
  const hashed = state.hashedCount++

  hashedOutput = grown(hashedOutput, hashed + 1)
  hashedNext = grown(hashedNext, hashed + 1)
  hashedKeys = grown(hashedKeys, (hashed + 1) * cornerKeyLength)
  hashedKeys.set(cornerKey.subarray(0, cornerKeyLength), hashed * cornerKeyLength)
  hashedOutput[hashed] = output
  hashedNext[hashed] = state.hashedVertices.get(hash) ?? -1
  state.hashedVertices.set(hash, hashed)
}

/** Upstream's `readInterpolatedAttribute` for components below `size`, in its order of operations, into `cornerValues`. */
const interpolate = (attribute: SourceAttribute, indices: ClipTriangle['indices'], corner: Vector3, offset: number): number => {
  const size = Math.min(attribute.itemSize, 4)
  let squared = 0

  for (let component = 0; component < size; component++) {
    const value =
      0 +
      readComponent(attribute, indices.a, component) * corner.x +
      readComponent(attribute, indices.b, component) * corner.y +
      readComponent(attribute, indices.c, component) * corner.z

    cornerValues[offset + component] = value
    squared += value * value
  }

  return squared
}

/**
 * An interpolated corner as upstream's `getVertexHash` reads it: every attribute interpolated, directions renormalized, into
 * `cornerValues`, and rounded to 1e-5 (`hashVertex`) into `cornerKey`. Two corners are one vertex upstream when their keys
 * match. Returns a hash of the key.
 */
const readCorner = (geometry: BufferGeometry, indices: ClipTriangle['indices'], corner: Vector3): number => {
  let hash = FNV_OFFSET
  let offset = 0

  cornerKeyLength = 0

  for (const name in geometry.attributes) {
    const attribute = geometry.attributes[name]!
    const size = Math.min(attribute.itemSize, 4)

    cornerValues = grown(cornerValues, offset + 4)
    cornerKey = grown(cornerKey, offset + 4)

    const squared = interpolate(attribute, indices, corner, offset)

    if (isDirection(name)) {
      const inverse = 1 / (Math.sqrt(squared) || 1)

      for (let component = 0; component < size; component++) cornerValues[offset + component]! *= inverse
    }

    // Upstream's hash leaves out an attribute of more than 4 components.
    for (let component = 0; attribute.itemSize <= 4 && component < size; component++) {
      const rounded = ~~(cornerValues[offset + component]! * HASH_SCALE + 0.5)

      cornerKey[cornerKeyLength++] = rounded
      hash = Math.imul(hash ^ rounded, FNV_PRIME)
    }

    offset += 4
  }

  return hash
}

/** Upstream's `getVertexData`: the kept attributes of the corner `readCorner` last read. */
const appendCornerValues = (state: ClipState): void => {
  const { attributes } = state.mesh.geometry
  let offset = 0

  for (const name in attributes) {
    const target = state.interpolated.get(name)

    if (target !== undefined) for (let component = 0; component < attributes[name]!.itemSize; component++) target.push(cornerValues[offset + component]!)

    offset += 4
  }
}

/**
 * Upstream's `pushTriangle` for one corner of a piece: on a source vertex when one weight is 1 (`getVertexHash`'s test),
 * otherwise a vertex of its own unless an earlier one has the same rounded attributes. `clipped`: its value under the
 * last split is 0.
 */
export const addPieceCorner = (indices: ClipTriangle['indices'], corner: Vector3, clipped: boolean, state: ClipState): void => {
  const geometry = state.mesh.geometry
  let source = -1

  if (corner.x === 1) source = indices.a
  else if (corner.y === 1) source = indices.b
  else if (corner.z === 1) source = indices.c

  const hash = source === -1 ? readCorner(geometry, indices, corner) : 0
  let output = source === -1 ? findHashed(state, hash) : remap[source]!

  if (output === -1) {
    // Upstream writes the first piece to reach a vertex with its own interpolation, even on a source vertex.
    if (source !== -1) readCorner(geometry, indices, corner)

    appendCornerValues(state)
    output = addVertex(-1 - state.interpolatedCount++, clipped, state)

    if (source === -1) addHashed(state, hash, output)
    else remap[source] = output
  }

  addCorner(output, state)
}

/** How `copyVertex` reads one attribute. */
interface AttributeReading {
  attribute: SourceAttribute
  /** The attribute's array when a component is read straight from it, else null. */
  plain: ArrayLike<number> | null
  /** Renormalized as upstream's `Vector4.normalize` does on every vertex it writes. */
  direction: boolean
}

const readSource = ({ attribute, plain }: AttributeReading, source: number, component: number): number =>
  plain === null ? readComponent(attribute, source, component) : plain[source * attribute.itemSize + component]!

/** A source vertex's components, at `offset` in `target`. */
const copyVertex = (target: Writable, offset: number, reading: AttributeReading, source: number): void => {
  const { itemSize } = reading.attribute
  let inverse = 1

  if (reading.direction) {
    let squared = 0

    for (let component = 0; component < itemSize; component++) {
      const value = readSource(reading, source, component)

      squared += value * value
    }

    inverse = 1 / (Math.sqrt(squared) || 1)
  }

  for (let component = 0; component < itemSize; component++) {
    const value = readSource(reading, source, component)

    // `+ 0` as upstream's interpolation from 0 does: -0 becomes 0.
    target[offset + component] = reading.direction ? value * inverse : value + 0
  }
}

/** Writes one attribute of every output vertex: copied from its source vertex, or upstream's interpolated values. */
const writeAttribute = (target: Writable, attribute: SourceAttribute, name: string, state: ClipState): void => {
  const { itemSize } = attribute
  const interpolated = state.interpolated.get(name)!
  const reading = { attribute, plain: isPlain(attribute) ? (attribute.array as ArrayLike<number>) : null, direction: isDirection(name) }

  for (let vertex = 0; vertex < state.vertices; vertex++) {
    const source = outputSources[vertex]!
    const offset = vertex * itemSize

    if (source >= 0) {
      copyVertex(target, offset, reading, source)
      continue
    }

    const from = (-1 - source) * itemSize

    for (let component = 0; component < itemSize; component++) target[offset + component] = interpolated[from + component]!
  }
}

const attributeOf = (attribute: SourceAttribute, name: string, state: ClipState): BufferAttribute => {
  const Constructor = attribute.array.constructor as new (length: number) => TypedArray
  const target = new Constructor(state.vertices * attribute.itemSize)

  writeAttribute(target, attribute, name, state)

  const copy = new BufferAttribute(target, attribute.itemSize, attribute.normalized)

  copy.gpuType = (attribute as BufferAttribute).gpuType

  return copy
}

/** Upstream's `getClippedData` result, from what the clip wrote. */
export const finishClippedData = (names: string[], state: ClipState): ClippedData => {
  const source = state.mesh.geometry
  const attributes = Object.fromEntries(
    names.map(name => {
      const attribute = source.getAttribute(name)
      const values = new Array<number>(state.vertices * attribute.itemSize).fill(0)

      writeAttribute(values, attribute, name, state)

      return [name, values]
    }),
  )
  const vertexIsClipped = new Array<boolean>(state.vertices).fill(false)

  for (let vertex = 0; vertex < state.vertices; vertex++) vertexIsClipped[vertex] = outputClipped[vertex] === 1

  return { index: Array.from(outputIndex.subarray(0, state.corners)), attributes, vertexIsClipped }
}

/** Upstream's `constructMesh`'s geometry, from what the clip wrote. */
export const finishClip = (names: string[], state: ClipState): BufferGeometry => {
  const source = state.mesh.geometry
  const geometry = new BufferGeometry()
  const corners = outputIndex.subarray(0, state.corners)

  geometry.setIndex(new BufferAttribute(state.vertices > 65535 ? corners.slice() : new Uint16Array(corners), 1, false))

  for (const name of names) geometry.setAttribute(name, attributeOf(source.getAttribute(name), name, state))

  return geometry
}
