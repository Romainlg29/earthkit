import type { PlacementResult } from './placementMessages.js'

/**
 * Internal: numbers appended one object at a time, in a typed array that grows by doubling (doubles, as a plain array
 * holds them), reused from tile to tile.
 * @internal
 */
export class GrowableValues {
  values = new Float64Array(1024)
  length = 0

  /**
   * Makes room for `count` more values and returns where they start.
   * @hot
   */
  reserve(count: number): number {
    const start = this.length

    this.length += count
    if (this.length > this.values.length) this.grow()

    return start
  }

  /** Empties it, letting go of a buffer grown past `maximumKeptLength` values. */
  clear(maximumKeptLength: number): void {
    this.length = 0
    if (this.values.length > maximumKeptLength) this.values = new Float64Array(1024)
  }

  protected grow(): void {
    let capacity = this.values.length * 2

    while (capacity < this.length) capacity *= 2

    const values = new Float64Array(capacity)

    values.set(this.values)
    this.values = values
  }
}

/** Internal: the numbers each placed object holds in `GrowableValues`, in this order. */
export const PLACED_STRIDE = 21

/** What placing a tile gathered, for `writeResult`. */
export interface PlacementTally {
  /** Per object, `PLACED_STRIDE` numbers: see `PlacementPass.store`. */
  placed: GrowableValues
  /** Per object, its `attributeCount` attributes. */
  attributeValues: GrowableValues
  attributeCount: number
  candidates: number
  maximumHeightOffset: number
  variantCount: number
}

/** The objects kept (the highest ranks), grouped by variant, and how many of each variant. */
const orderObjects = (tally: PlacementTally, count: number): { order: Uint32Array; variantCounts: Uint32Array } => {
  const placed = tally.placed.values
  const total = tally.placed.length / PLACED_STRIDE
  const { variantCount } = tally
  const variantOf = (at: number): number => Math.min(variantCount - 1, Math.max(0, placed[at * PLACED_STRIDE + 14]!)) || 0
  // The highest ranks kept (a stable sort: ties stay in placing order), then grouped by variant (a counting sort, stable
  // too, so each group's ranks stay in order).
  const byRank = new Uint32Array(total)
  const rankOf = new Float64Array(total)

  for (let at = 0; at < total; at++) {
    byRank[at] = at
    rankOf[at] = placed[at * PLACED_STRIDE + 13]!
  }

  byRank.sort((first, second) => rankOf[second]! - rankOf[first]!)
  const variantCounts = new Uint32Array(variantCount)

  for (let at = 0; at < count; at++) variantCounts[variantOf(byRank[at]!)]!++

  const groupStarts = new Uint32Array(variantCount)

  for (let variant = 1; variant < variantCount; variant++) groupStarts[variant] = groupStarts[variant - 1]! + variantCounts[variant - 1]!

  const order = new Uint32Array(count)

  for (let at = 0; at < count; at++) {
    const kept = byRank[at]!

    order[groupStarts[variantOf(kept)]!++] = kept
  }

  return { order, variantCounts }
}

/** Writes each kept object's arrays of a `PlacementResult`. */
class ResultWriter {
  readonly matrices: Float32Array
  readonly instances: Float32Array
  readonly lifts: Float32Array
  readonly ranks: Float32Array
  readonly grounds: Float32Array
  readonly groundOffsets: Float32Array
  readonly attributes: Float32Array
  protected readonly lifted: number

  constructor(
    count: number,
    protected readonly tally: PlacementTally,
    protected readonly inverse: number[],
    exaggeration: number,
  ) {
    this.attributes = new Float32Array(count * tally.attributeCount)
    this.matrices = new Float32Array(count * 16)
    this.instances = new Float32Array(count * 4)
    this.lifts = new Float32Array(count * 3)
    this.ranks = new Float32Array(count)
    this.grounds = new Float32Array(count * 4)
    this.groundOffsets = new Float32Array(count * 4)
    this.lifted = exaggeration - 1
  }

  /**
   * Writes the object placed `placedIndex`-th as the `at`-th, and returns its scale.
   * @hot
   */
  write(at: number, placedIndex: number): number {
    const from = placedIndex * PLACED_STRIDE
    const placed = this.tally.placed.values
    const size = this.writeMatrix(at, from)

    this.instances[at * 4 + 3] = placed[from + 13]!
    this.lifts[at * 3] = placed[from + 3]!
    this.lifts[at * 3 + 1] = placed[from + 4]!
    this.lifts[at * 3 + 2] = placed[from + 5]!
    this.ranks[at] = placed[from + 13]!
    this.writeGround(at, from, size)
    const { attributeCount } = this.tally

    for (let attribute = 0; attribute < attributeCount; attribute++) {
      this.attributes[at * attributeCount + attribute] = this.tally.attributeValues.values[placedIndex * attributeCount + attribute]!
    }

    return size
  }

  /**
   * The object's matrix in the mesh's frame and its origin (`instances` xyz); returns its scale.
   * @hot
   */
  protected writeMatrix(at: number, from: number): number {
    const placed = this.tally.placed.values
    const { matrices, inverse } = this
    const x = placed[from]! + placed[from + 3]! * this.lifted
    const y = placed[from + 1]! + placed[from + 4]! * this.lifted
    const z = placed[from + 2]! + placed[from + 5]! * this.lifted
    // The object's axes in the world: +y along its direction, +z forward, +x = y × z; scaled.
    const upX = placed[from + 6]!
    const upY = placed[from + 7]!
    const upZ = placed[from + 8]!
    const forwardX = placed[from + 9]!
    const forwardY = placed[from + 10]!
    const forwardZ = placed[from + 11]!
    const size = placed[from + 12]!
    const offset = at * 16

    matrices[offset] = (upY * forwardZ - upZ * forwardY) * size
    matrices[offset + 1] = (upZ * forwardX - upX * forwardZ) * size
    matrices[offset + 2] = (upX * forwardY - upY * forwardX) * size
    matrices[offset + 4] = upX * size
    matrices[offset + 5] = upY * size
    matrices[offset + 6] = upZ * size
    matrices[offset + 8] = forwardX * size
    matrices[offset + 9] = forwardY * size
    matrices[offset + 10] = forwardZ * size
    matrices[offset + 12] = x
    matrices[offset + 13] = y
    matrices[offset + 14] = z
    matrices[offset + 15] = 1
    // From the world's axes into the mesh's frame: each column through the inverse of the mesh's 3 × 3.
    for (let column = 0; column < 3; column++) {
      const axis = offset + column * 4
      const axisX = matrices[axis]!
      const axisY = matrices[axis + 1]!
      const axisZ = matrices[axis + 2]!

      matrices[axis] = inverse[0]! * axisX + inverse[1]! * axisY + inverse[2]! * axisZ
      matrices[axis + 1] = inverse[3]! * axisX + inverse[4]! * axisY + inverse[5]! * axisZ
      matrices[axis + 2] = inverse[6]! * axisX + inverse[7]! * axisY + inverse[8]! * axisZ
    }

    this.instances[at * 4] = x
    this.instances[at * 4 + 1] = y
    this.instances[at * 4 + 2] = z

    return size
  }

  /**
   * The ground's normal under the object, into the mesh's frame (unit), and its scale; where the ground is from its origin.
   * @hot
   */
  protected writeGround(at: number, from: number, size: number): void {
    const placed = this.tally.placed.values
    const { inverse } = this
    const groundX = placed[from + 15]!
    const groundY = placed[from + 16]!
    const groundZ = placed[from + 17]!
    const meshX = inverse[0]! * groundX + inverse[1]! * groundY + inverse[2]! * groundZ
    const meshY = inverse[3]! * groundX + inverse[4]! * groundY + inverse[5]! * groundZ
    const meshZ = inverse[6]! * groundX + inverse[7]! * groundY + inverse[8]! * groundZ
    const meshLength = Math.sqrt(meshX * meshX + meshY * meshY + meshZ * meshZ) || 1

    this.grounds[at * 4] = meshX / meshLength
    this.grounds[at * 4 + 1] = meshY / meshLength
    this.grounds[at * 4 + 2] = meshZ / meshLength
    // In mesh units: a mesh scaled by s takes 1 / s of them per metre (the normal's length through the inverse).
    this.grounds[at * 4 + 3] = size * meshLength
    this.groundOffsets[at * 4] = placed[from + 18]!
    this.groundOffsets[at * 4 + 1] = placed[from + 19]!
    this.groundOffsets[at * 4 + 2] = placed[from + 20]!
    this.groundOffsets[at * 4 + 3] = meshLength
  }
}

/** What a tile's result carries beside the objects. */
export interface PlacementResultOptions {
  id: number
  exaggeration: number
  maximumInstances: number
  /** The inverse of the mesh's 3 × 3, row-major: from the world's axes into the mesh's frame. */
  inverse: number[]
}

/**
 * Internal: sorts placed objects by rank, keeps the first `maximumInstances` and writes their matrices.
 * @internal
 */
export const writeResult = (tally: PlacementTally, options: PlacementResultOptions): PlacementResult => {
  const count = Math.min(tally.placed.length / PLACED_STRIDE, options.maximumInstances)
  const { order, variantCounts } = orderObjects(tally, count)
  const writer = new ResultWriter(count, tally, options.inverse, options.exaggeration)
  let maximumScale = 0

  for (let at = 0; at < count; at++) maximumScale = Math.max(maximumScale, writer.write(at, order[at]!))

  return {
    id: options.id,
    matrices: writer.matrices,
    instances: writer.instances,
    lifts: writer.lifts,
    ranks: writer.ranks,
    grounds: writer.grounds,
    groundOffsets: writer.groundOffsets,
    candidates: tally.candidates,
    maximumScale: count === 0 ? 1 : maximumScale,
    maximumHeightOffsetMeters: tally.maximumHeightOffset,
    variantCounts,
    attributes: writer.attributes,
    exaggeration: options.exaggeration,
  }
}
