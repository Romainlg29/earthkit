import type { Node } from 'three/webgpu'

// The culling's shared layout, settings and constants (`gpuCulling.ts` describes the culling).

/** Objects per workgroup: each tile's candidates are cut into chunks of this many, one workgroup each. */
export const CHUNK_SIZE = 64
/** A source object culled this frame, in the slots buffer. */
export const NO_SLOT = 0xffffffff
/** Unsigned integers per indirect draw entry (`drawIndexedIndirect`'s five; `drawIndirect` reads the first four). */
export const ARGUMENTS_STRIDE = 5
/** WebGPU's guaranteed `maxComputeWorkgroupsPerDimension`: more chunks spill into further rows. */
export const MAXIMUM_WORKGROUPS_PER_ROW = 65535

/** What a variant's pooled buffers hold: fixed per pool, a change builds a new pool. */
export interface CullingLayout {
  /** Per level of detail drawn (the contact shadows last, when on): its geometry's index count, or vertex count unindexed. */
  readonly levels: readonly { readonly count: number; readonly indexed: boolean }[]
  /** The app's per-object numbers, by their attribute names. */
  readonly attributeNames: readonly string[]
  /** Whether a level is an impostor: its axes per object are written too. */
  readonly impostor: boolean
  /** Whether the contact shadows are drawn (the last level): the ground under each object is written too. */
  readonly shadow: boolean
  /**
   * Where each level of detail after the first takes over, in metres (the uniforms its material reads, so an impostor
   * held off holds off here too): one fewer than the levels of detail.
   */
  readonly switches: readonly Node<'float'>[]
}

/** Values per object of its axes in the pool's sources: its matrix's first three columns (its origin is in its instance). */
export const AXES_STRIDE = 9

/** A tile's objects of one variant, as given to the pool, which copies them: they may be views into larger arrays. */
export interface CullingSource {
  /** Per object, its origin and its rank (4). */
  readonly instances: Float32Array
  /** Per object, its matrix (16). */
  readonly matrices: Float32Array
  /** The app's numbers, `attributeNames.length` per object (empty without any). */
  readonly attributes: Float32Array
  readonly grounds: Float32Array | null
  readonly groundOffsets: Float32Array | null
}

/** The attribute names the destination buffers are bound under (the materials read these). */
export interface CullingAttributeNames {
  readonly instance: string
  readonly axes: string
  readonly ground: string
  readonly groundOffset: string
}

/** The culling's settings, shared by every pool of a scatter. */
export interface CullingUniforms {
  readonly fullDensityDistance: Node<'float'>
  readonly maximumDistance: Node<'float'>
  readonly thinningCompensation: Node<'float'>
  /** An object's bounding radius about its origin, in metres at scale 1, with room for the wind and the contact shadows. */
  readonly radius: { value: number } & Node<'float'>
  /**
   * How far the contact shadows' discs reach from an object's origin, in metres at full density (their radius is not
   * scaled with the object, and they lie at the ground below a raised object); 0 without contact shadows.
   */
  readonly shadowReach: { value: number } & Node<'float'>
  /** The crossfade's width, as a share of each switch distance (`levelOfDetailCrossfade`). */
  readonly crossfade: Node<'float'>
  /** 1 when two crossfades of a variant overlap (an object may then show in three levels), else 0. */
  readonly crossfadesOverlap: Node<'float'>
}

/**
 * Internal: a first-fit allocator of ranges in `[0, capacity)`, merging freed neighbours.
 * @example
 * // no-check
 * const allocator = new RangeAllocator()
 * allocator.grow(1024)
 * const start = allocator.allocate(64)
 * allocator.release(start, 64)
 */
export class RangeAllocator {
  /** Free ranges, sorted by start: `[start, size]` pairs. */
  protected free: number[] = []
  capacity = 0

  /** The start of a free range of `size`, or -1 when none fits (grow, then try again). */
  allocate(size: number): number {
    const free = this.free

    for (let index = 0; index < free.length; index += 2) {
      const start = free[index]!
      const available = free[index + 1]!

      if (available < size) continue

      if (available === size) free.splice(index, 2)
      else {
        free[index] = start + size
        free[index + 1] = available - size
      }

      return start
    }

    return -1
  }

  release(start: number, size: number): void {
    if (size <= 0) return

    const free = this.free
    let index = 0

    while (index < free.length && free[index]! < start) index += 2

    free.splice(index, 0, start, size)
    // With the next, then the previous.
    if (index + 2 < free.length && start + size === free[index + 2]) {
      free[index + 1]! += free[index + 3]!
      free.splice(index + 2, 2)
    }

    if (index >= 2 && start === free[index - 2]! + free[index - 1]!) {
      free[index - 1]! += free[index + 1]!
      free.splice(index, 2)
    }
  }

  /** Grows to at least `capacity`, the new end free. */
  grow(capacity: number): void {
    if (capacity <= this.capacity) return

    this.release(this.capacity, capacity - this.capacity)
    this.capacity = capacity
  }

  /** The highest end of a range in use (0 when all are free). */
  used(): number {
    const free = this.free
    const length = free.length

    if (length >= 2 && this.capacity === free[length - 2]! + free[length - 1]!) return free[length - 2]!

    return this.capacity
  }
}
