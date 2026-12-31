import type { BufferAttribute, BufferGeometry, InterleavedBufferAttribute } from 'three'

/** Most triangles a leaf holds. */
const LEAF_TRIANGLES = 8
/** Below this many triangles a ray tests them all: the hierarchy would cost more than it saves. */
const HIERARCHY_MINIMUM_TRIANGLES = 64

/**
 * A bounding volume hierarchy over the triangles of an indexed geometry, in the mesh's own space: nodes in depth-first
 * order (a node's left child follows it), boxes as flat floats.
 *
 * @internal
 */
export interface TriangleHierarchy {
  /** Six floats a node: its box's minimum x, y, z then maximum x, y, z, grown so that rounding never loses a triangle. */
  boxes: Float32Array
  /** Two integers a node: an inner node's right child and 0, or a leaf's first entry in `triangles` and its count. */
  nodes: Int32Array
  /** The first index of each triangle (a multiple of 3), in leaf order. */
  triangles: Uint32Array
}

/** A geometry's hierarchy and the positions and index it was built from; null until a second cast at those asks for it. */
interface HierarchyRecord {
  hierarchy: TriangleHierarchy | null
  position: BufferAttribute | InterleavedBufferAttribute
  positionArray: ArrayLike<number>
  positionVersion: number
  index: BufferAttribute
  indexArray: ArrayLike<number>
  indexVersion: number
}

const records = new WeakMap<BufferGeometry, HierarchyRecord>()

/**
 * The geometry's triangle hierarchy, or null when its rays should test every triangle: without an index, with few
 * triangles, and on the first cast since its positions or index changed. A build costs several full tests, so a mesh met
 * once, or edited every frame (terrain edits move heights in place and mark them `needsUpdate`), never pays for one.
 *
 * @hot
 */
export const triangleHierarchyOf = (geometry: BufferGeometry): TriangleHierarchy | null => {
  const { index } = geometry
  const position = geometry.getAttribute('position')

  if (index === null || position === undefined || index.count < HIERARCHY_MINIMUM_TRIANGLES * 3) return null

  const record = records.get(geometry)
  const positionVersion = (position as BufferAttribute).version

  if (record === undefined) {
    startRecord(geometry, position, index)

    return null
  }

  if (
    record.position !== position ||
    record.positionArray !== position.array ||
    record.positionVersion !== positionVersion ||
    record.index !== index ||
    record.indexArray !== index.array ||
    record.indexVersion !== index.version
  ) {
    record.hierarchy = null
    record.position = position
    record.positionArray = position.array
    record.positionVersion = positionVersion
    record.index = index
    record.indexArray = index.array
    record.indexVersion = index.version

    return null
  }

  record.hierarchy ??= buildTriangleHierarchy(position.array, index.array, index.count)

  return record.hierarchy
}

/** Remembers a geometry first met, once per geometry: not hot. */
const startRecord = (geometry: BufferGeometry, position: BufferAttribute | InterleavedBufferAttribute, index: BufferAttribute): void => {
  records.set(geometry, {
    hierarchy: null,
    position,
    positionArray: position.array,
    positionVersion: (position as BufferAttribute).version,
    index,
    indexArray: index.array,
    indexVersion: index.version,
  })
}

/** Bits of a centroid's Morton code per axis: 3 × 10, sorted in three passes of 10 bits. */
const MORTON_BITS = 10
const RADIX = 1 << MORTON_BITS
const DIGIT_MASK = RADIX - 1

/**
 * Builds the hierarchy over the triangles of `indices` (3 a triangle, positions 3 floats a vertex): triangles sorted along
 * a Morton curve through their centroids (a radix sort, O(n)), each node split where the curve's highest differing bit
 * flips (Karras's linear BVH), boxes filled from the leaves up.
 */
export const buildTriangleHierarchy = (positions: ArrayLike<number>, indices: ArrayLike<number>, indexCount: number): TriangleHierarchy => {
  const triangleCount = Math.floor(indexCount / 3)
  // Three times each centroid: only their order along the curve counts.
  const centroids = new Float32Array(triangleCount * 3)
  const centroidBox = emptyBox()

  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const vertexA = indices[triangle * 3]! * 3
    const vertexB = indices[triangle * 3 + 1]! * 3
    const vertexC = indices[triangle * 3 + 2]! * 3

    for (let axis = 0; axis < 3; axis++) centroids[triangle * 3 + axis] = positions[vertexA + axis]! + positions[vertexB + axis]! + positions[vertexC + axis]!

    extendBox(centroidBox, 0, centroids, triangle * 3)
  }

  const codes = new Uint32Array(triangleCount)
  // One scale for the three axes, so cells are cubes: a heightfield's thin axis then takes few of the code's bits, where
  // a scale per axis would split a tile by height first and leave boxes as wide as the tile.
  const minimumX = centroidBox[0]!
  const minimumY = centroidBox[1]!
  const minimumZ = centroidBox[2]!
  const extent = Math.max(centroidBox[3]! - minimumX, centroidBox[4]! - minimumY, centroidBox[5]! - minimumZ)
  const scale = extent > 0 ? DIGIT_MASK / extent : 0

  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const x = spreadBits((centroids[triangle * 3]! - minimumX) * scale)
    const y = spreadBits((centroids[triangle * 3 + 1]! - minimumY) * scale)
    const z = spreadBits((centroids[triangle * 3 + 2]! - minimumZ) * scale)

    codes[triangle] = (x | (y << 1) | (z << 2)) >>> 0
  }

  const triangles = sortByCode(codes, triangleCount)
  // Every inner node has two children that hold triangles: fewer than 2n nodes.
  const capacity = 2 * triangleCount
  const build: Build = { positions, indices, triangles, codes, boxes: new Float32Array(capacity * 6), nodes: new Int32Array(capacity * 2), nodeCount: 0 }

  if (triangleCount > 0) buildNode(build, 0, triangleCount)

  const boxes = build.boxes.slice(0, build.nodeCount * 6)

  growBoxes(boxes)

  return { boxes, nodes: build.nodes.slice(0, build.nodeCount * 2), triangles }
}

/**
 * The triangles' first indices (3 a triangle) in the order of their codes, by a least significant digit radix sort; `codes`
 * is left sorted too.
 */
const sortByCode = (codes: Uint32Array, triangleCount: number): Uint32Array => {
  let order = new Uint32Array(triangleCount)
  let sorted = new Uint32Array(triangleCount)
  const counts = new Uint32Array(RADIX)

  for (let triangle = 0; triangle < triangleCount; triangle++) order[triangle] = triangle

  for (let shift = 0; shift < 3 * MORTON_BITS; shift += MORTON_BITS) {
    counts.fill(0)
    for (let entry = 0; entry < triangleCount; entry++) counts[(codes[order[entry]!]! >>> shift) & DIGIT_MASK]!++

    let total = 0

    for (let digit = 0; digit < RADIX; digit++) {
      const count = counts[digit]!

      counts[digit] = total
      total += count
    }

    for (let entry = 0; entry < triangleCount; entry++) {
      const triangle = order[entry]!

      sorted[counts[(codes[triangle]! >>> shift) & DIGIT_MASK]!++] = triangle
    }

    const swap = order

    order = sorted
    sorted = swap
  }

  for (let entry = 0; entry < triangleCount; entry++) {
    sorted[entry] = codes[order[entry]!]!
    order[entry] = order[entry]! * 3
  }

  codes.set(sorted)

  return order
}

/** A cell number (0 to 1023, cut down when it is not) with its bits spread to every third bit. */
const spreadBits = (cell: number): number => {
  let spread = cell & DIGIT_MASK

  spread = (spread | (spread << 16)) & 0x30000ff
  spread = (spread | (spread << 8)) & 0x300f00f
  spread = (spread | (spread << 4)) & 0x30c30c3
  spread = (spread | (spread << 2)) & 0x9249249

  return spread
}

/** What a build reads and writes. */
interface Build {
  positions: ArrayLike<number>
  indices: ArrayLike<number>
  triangles: Uint32Array
  /** The triangles' Morton codes, in the order of `triangles`. */
  codes: Uint32Array
  boxes: Float32Array
  nodes: Int32Array
  nodeCount: number
}

/** Writes the node over `triangles[start..end]` and its subtree, depth first. */
const buildNode = (build: Build, start: number, end: number): void => {
  const node = build.nodeCount++
  const { boxes, nodes } = build
  const offset = node * 6

  if (end - start <= LEAF_TRIANGLES) {
    nodes[node * 2] = start
    nodes[node * 2 + 1] = end - start
    leafBox(build, offset, start, end)

    return
  }

  const middle = splitOf(build.codes, start, end)
  const left = offset + 6

  buildNode(build, start, middle)
  const right = build.nodeCount

  buildNode(build, middle, end)
  nodes[node * 2] = right
  nodes[node * 2 + 1] = 0
  const rightOffset = right * 6

  boxes[offset] = Math.min(boxes[left]!, boxes[rightOffset]!)
  boxes[offset + 1] = Math.min(boxes[left + 1]!, boxes[rightOffset + 1]!)
  boxes[offset + 2] = Math.min(boxes[left + 2]!, boxes[rightOffset + 2]!)
  boxes[offset + 3] = Math.max(boxes[left + 3]!, boxes[rightOffset + 3]!)
  boxes[offset + 4] = Math.max(boxes[left + 4]!, boxes[rightOffset + 4]!)
  boxes[offset + 5] = Math.max(boxes[left + 5]!, boxes[rightOffset + 5]!)
}

/**
 * Where a run of sorted codes splits: at the first code with the highest bit in which the run's ends differ set, so each
 * side is one cell of the curve; at the middle when all codes are the same. Depth stays under 30 + log2(n).
 */
const splitOf = (codes: Uint32Array, start: number, end: number): number => {
  const first = codes[start]!
  const difference = (first ^ codes[end - 1]!) >>> 0

  if (difference === 0) return start + ((end - start) >> 1)

  const bit = 1 << (31 - Math.clz32(difference))
  let low = start + 1
  let high = end - 1

  // The first entry in low..high with `bit` set: the ends differ there, and all codes share the bits above it.
  while (low < high) {
    const middle = (low + high) >> 1

    if ((codes[middle]! & bit) === 0) low = middle + 1
    else high = middle
  }

  return low
}

/** A leaf's box: exact, as its corners are float32 positions. */
const leafBox = (build: Build, offset: number, start: number, end: number): void => {
  const { positions, indices, triangles, boxes } = build

  boxes.fill(Infinity, offset, offset + 3)
  boxes.fill(-Infinity, offset + 3, offset + 6)
  for (let entry = start; entry < end; entry++) {
    const first = triangles[entry]!

    extendBox(boxes, offset, positions, indices[first]! * 3)
    extendBox(boxes, offset, positions, indices[first + 1]! * 3)
    extendBox(boxes, offset, positions, indices[first + 2]! * 3)
  }
}

const emptyBox = (): Float32Array => new Float32Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity])

/** Grows the box at `offset` to hold the point at `point` in `points` (3 floats a point); a NaN coordinate leaves it as it is. */
const extendBox = (box: Float32Array, offset: number, points: ArrayLike<number>, point: number): void => {
  const x = points[point]!
  const y = points[point + 1]!
  const z = points[point + 2]!

  if (x < box[offset]!) box[offset] = x

  if (y < box[offset + 1]!) box[offset + 1] = y

  if (z < box[offset + 2]!) box[offset + 2] = z

  if (x > box[offset + 3]!) box[offset + 3] = x

  if (y > box[offset + 4]!) box[offset + 4] = y

  if (z > box[offset + 5]!) box[offset + 5] = z
}

/**
 * Grows every box by a few float32 steps at the mesh's largest coordinate: the ray's box test, rounded, then never loses
 * a triangle its exact test meets, and float32 rounding of a grown bound moves it by less than the margin.
 */
const growBoxes = (boxes: Float32Array): void => {
  let largest = 0

  for (let value = 0; value < Math.min(6, boxes.length); value++) largest = Math.max(largest, Math.abs(boxes[value]!))

  const margin = largest * 2 ** -18 + 1e-9

  for (let offset = 0; offset < boxes.length; offset += 6) {
    boxes[offset] = boxes[offset]! - margin
    boxes[offset + 1] = boxes[offset + 1]! - margin
    boxes[offset + 2] = boxes[offset + 2]! - margin
    boxes[offset + 3] = boxes[offset + 3]! + margin
    boxes[offset + 4] = boxes[offset + 4]! + margin
    boxes[offset + 5] = boxes[offset + 5]! + margin
  }
}
