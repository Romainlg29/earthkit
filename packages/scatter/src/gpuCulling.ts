import { BufferGeometry, Frustum, Matrix4, Vector4, type Camera } from 'three'
import {
  atomicAdd,
  atomicLoad,
  atomicStore,
  exp2,
  Fn,
  globalId,
  If,
  localId,
  max,
  min,
  pow,
  select,
  storage,
  uint,
  uniform,
  vec4,
  workgroupId,
} from 'three/tsl'
import {
  IndirectStorageBufferAttribute,
  StorageBufferAttribute,
  StorageInstancedBufferAttribute,
  type ComputeNode,
  type Node,
  type WebGPURenderer,
} from 'three/webgpu'

/**
 * Per-object culling on the GPU (WebGPU only): each variant's objects live in pooled buffers, every tile in a range of
 * them. Once a frame, one compute call tests the candidates of every tile drawn (the first `visibleCount` by rank)
 * against the view frustum and their own fade distance, packs the survivors into the tile's range of the destination
 * buffers its meshes draw from, nearest distance band first, and writes each level of detail's run of them into the
 * tile's indirect draw arguments (`firstInstance`, `instanceCount`), so each level draws only its own objects. So off-screen objects cost neither vertices nor fragments,
 * with the same draw calls as without culling.
 */

/** Objects per workgroup: each tile's candidates are cut into chunks of this many, one workgroup each. */
const CHUNK_SIZE = 64
/** A source object culled this frame, in the slots buffer. */
const NO_SLOT = 0xffffffff
/** Unsigned integers per indirect draw entry (`drawIndexedIndirect`'s five; `drawIndirect` reads the first four). */
const ARGUMENTS_STRIDE = 5
/** WebGPU's guaranteed `maxComputeWorkgroupsPerDimension`: more chunks spill into further rows. */
const MAXIMUM_WORKGROUPS_PER_ROW = 65535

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

/** A tile's objects of one variant, as given to the pool. */
export interface CullingSource {
  readonly instances: Float32Array
  readonly matrices: Float32Array
  /** The app's numbers, `attributeNames.length` per object (empty without any). */
  readonly attributes: Float32Array
  readonly grounds: Float32Array | null
  readonly groundOffsets: Float32Array | null
}

/** The attribute names the destination buffers are bound under (the materials read these). */
export interface CullingAttributeNames {
  readonly instance: string
  readonly up: string
  readonly forward: string
  readonly right: string
  readonly ground: string
  readonly groundOffset: string
}

/**
 * Internal: a tile's place in a variant's pool: its range of objects and its slot in the per-tile arrays.
 * @example
 * // no-check
 * const handle = pool.add(count, source, rebind)
 * pool.release(handle)
 */
export class CullingHandle {
  /** Its range of objects. */
  start = 0
  /** Its entry in the per-tile arrays (view matrices, draw arguments). */
  slot = -1
  constructor(
    readonly pool: CullingPool,
    readonly count: number,
    readonly source: CullingSource,
    /** Called when the pool's buffers were replaced: the tile's meshes take the new ones. */
    readonly rebind: () => void,
  ) {}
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

const frustum = new Frustum()

/**
 * Internal: the culling of one scatter: its pools (one per variant), its frustum, its compute call.
 * @example
 * // no-check
 * const culling = new GpuCulling(uniforms, names)
 * const pool = culling.pool(0, layout)
 */
export class GpuCulling {
  readonly pools: (CullingPool | null)[] = []
  /**
   * The view frustum's side planes in view space (inward normal in xyz, distance in w). Not its near and far planes:
   * the sides meet at the camera, so they already leave out what is behind it, the fade leaves out what is too far,
   * and the sides read the same whatever the depth convention (reversed, logarithmic).
   */
  protected readonly planes = Array.from({ length: 4 }, () => uniform(new Vector4()))
  protected readonly kernels: ComputeNode[] = []
  /** What the last call culled for: skipped when neither the camera nor any tile changed since. */
  protected readonly lastProjection = new Matrix4()
  protected lastVersion = -1
  /** Bumped whenever a tile is added, moved or removed, or a setting the culling reads changes. */
  version = 0

  constructor(
    readonly uniforms: CullingUniforms,
    readonly names: CullingAttributeNames,
  ) {}

  /** The pool for a variant, built anew when its layout changed (its tiles must all have been released). */
  pool(variant: number, layout: CullingLayout): CullingPool {
    let pool = this.pools[variant] ?? null

    if (pool !== null && !sameLayout(pool.layout, layout)) {
      pool.dispose()
      pool = null
    }

    if (pool === null) {
      pool = new CullingPool(layout, this.uniforms, this.planes, this.names)
      this.pools[variant] = pool
    }

    return pool
  }

  /**
   * Culls the tiles queued this frame (`CullingPool.queue`), in one compute call. `camera` gives the frustum; nothing is
   * dispatched when neither it nor any tile changed since the last call.
   */
  run(renderer: WebGPURenderer, camera: Camera): void {
    let queued = 0
    // The same tiles, counts and model-view matrices as last time (a tile shown again may hold counts from another
    // view; the earth may move under a still camera), the same projection, nothing placed or moved since.
    let changed = this.lastVersion !== this.version || !this.lastProjection.equals(camera.projectionMatrix)

    for (const pool of this.pools) {
      if (pool === null) continue

      queued += pool.queuedChunks()
      // Each pool compares (and keeps) its own queue: every one is checked, so each keeps this frame's.
      if (pool.queueChanged()) changed = true
    }

    const unchanged = !changed

    if (unchanged || queued === 0) {
      for (const pool of this.pools) pool?.clearQueue()

      return
    }

    this.lastVersion = this.version
    this.lastProjection.copy(camera.projectionMatrix)
    frustum.setFromProjectionMatrix(camera.projectionMatrix)
    for (let index = 0; index < 4; index++) {
      const plane = frustum.planes[index]!

      this.planes[index]!.value.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant)
    }

    const kernels = this.kernels

    kernels.length = 0
    for (const pool of this.pools) pool?.collect(kernels)

    if (kernels.length > 0) void renderer.compute(kernels)
  }

  dispose(): void {
    for (const pool of this.pools) pool?.dispose()

    this.pools.length = 0
  }
}

/**
 * Internal: whether a renderer can cull on the GPU: WebGPU, initialised, with indirect draws that start past the first instance.
 * @example
 * // no-check
 * const culls = settings.gpuCulling && supportsGpuCulling(renderer)
 */
export const supportsGpuCulling = (renderer: WebGPURenderer | undefined): boolean => {
  if (renderer === undefined || !renderer.hasInitialized()) return false

  const backend = renderer.backend as { isWebGPUBackend?: boolean }
  // Not under a velocity output (temporal anti-aliasing, motion blur): three would copy each mesh's whole pooled
  // matrices every frame for the previous positions, which the packing reorders anyway.
  const mrt = (renderer as { getMRT?: () => { has?: (name: string) => boolean } | null }).getMRT?.()

  if (mrt?.has?.('velocity') === true) return false

  return backend.isWebGPUBackend === true && renderer.hasFeature('indirect-first-instance')
}

const sameLayout = (first: CullingLayout, second: CullingLayout): boolean => {
  return (
    first.impostor === second.impostor &&
    first.shadow === second.shadow &&
    first.levels.length === second.levels.length &&
    first.levels.every((level, index) => level.count === second.levels[index]!.count && level.indexed === second.levels[index]!.indexed) &&
    first.switches.length === second.switches.length &&
    first.switches.every((each, index) => each === second.switches[index]) &&
    first.attributeNames.length === second.attributeNames.length &&
    first.attributeNames.every((name, index) => name === second.attributeNames[index])
  )
}

type FloatStorage = StorageBufferAttribute | StorageInstancedBufferAttribute

/**
 * Internal: one variant's pooled buffers, its tiles' ranges in them, and the kernels that cull them.
 * @example
 * // no-check
 * const pool = culling.pool(variant, layout)
 * const handle = pool.add(count, source, rebind)
 */
export class CullingPool {
  protected readonly objects = new RangeAllocator()
  protected readonly slots = new RangeAllocator()
  protected readonly handles = new Set<CullingHandle>()

  // Sources: the tiles' objects as placed (read by the culling only).
  protected sourceInstances!: StorageBufferAttribute
  protected sourceMatrices!: StorageBufferAttribute
  protected sourceAttributes: StorageBufferAttribute | null = null
  protected sourceGrounds: StorageBufferAttribute | null = null
  protected sourceGroundOffsets: StorageBufferAttribute | null = null
  // Destinations: the objects drawn, packed per tile from its range's start (bound to the tiles' meshes).
  instances!: StorageInstancedBufferAttribute
  matrices!: StorageInstancedBufferAttribute
  attributes: StorageInstancedBufferAttribute[] = []
  up: StorageInstancedBufferAttribute | null = null
  forward: StorageInstancedBufferAttribute | null = null
  right: StorageInstancedBufferAttribute | null = null
  grounds: StorageInstancedBufferAttribute | null = null
  groundOffsets: StorageInstancedBufferAttribute | null = null
  /** Per source object: its distance bucket once tested, then where it was packed this frame (`NO_SLOT`: culled). */
  protected objectSlots!: StorageBufferAttribute
  /** Per tile slot: its objects counted per distance bucket, then each bucket's next free place (`2 × buckets`). */
  protected counters!: StorageBufferAttribute
  /** Per tile slot: its range's start. */
  protected starts!: StorageBufferAttribute
  /** Per tile slot and level: its indirect draw arguments. */
  drawArguments!: IndirectStorageBufferAttribute
  /** Per tile slot: its model-view matrix. */
  protected views!: StorageBufferAttribute
  /** Per workgroup this frame: its first source object, how many, its tile slot and its tile's range start. */
  protected work!: StorageBufferAttribute
  protected workCount = 0
  /** The queue last culled (its work and the queued tiles' model-views), to skip a frame that changes nothing. */
  protected lastWork = new Uint32Array(0)
  protected lastViews = new Float32Array(0)
  protected viewsThisFrame = new Float32Array(64 * 16)
  protected viewCount = 0

  // The kernels' buffers, swapped when the pool grows.
  protected readonly nodes: { node: { value: unknown }; get: () => unknown }[] = []
  protected readonly entryCount = uniform(0, 'uint')
  /** Chunks queued this frame: the dispatch spans rows of up to `MAXIMUM_WORKGROUPS_PER_ROW` workgroups. */
  protected readonly chunkCount = uniform(0, 'uint')
  /** Tile slots in use: the prefix kernel runs over each. */
  protected readonly slotCount = uniform(0, 'uint')
  /** Distance buckets: each level of detail alone, and each crossfade between two (`2 × levels − 1`). */
  protected readonly buckets: number
  protected readonly resetKernel: ComputeNode
  protected readonly classifyKernel: ComputeNode
  protected readonly prefixKernel: ComputeNode
  protected readonly placeKernel: ComputeNode
  protected readonly extraKernels: ComputeNode[] = []

  constructor(
    readonly layout: CullingLayout,
    protected readonly uniforms: CullingUniforms,
    planes: readonly Node<'vec4'>[],
    protected readonly names: CullingAttributeNames,
  ) {
    const meshLevels = layout.levels.length - (layout.shadow ? 1 : 0)
    const buckets = (this.buckets = 2 * meshLevels - 1)
    const counterStride = 2 * buckets

    this.allocateObjects(1024)
    this.allocateSlots(32)
    this.work = new StorageBufferAttribute(new Uint32Array(64 * 4), 4)
    const levelCount = layout.levels.length
    const extras = layout.impostor || layout.shadow || layout.attributeNames.length > 0

    const bind = <T extends Node>(create: (value: never) => T, get: () => unknown): T => {
      const node = create(get() as never)

      this.nodes.push({ node: node as unknown as { value: unknown }, get })

      return node
    }
    const storageOf = (get: () => unknown, type: string, atomic = false): Node =>
      bind(value => {
        const node = storage(value as FloatStorage, type as 'float', 0)

        return (atomic ? node.toAtomic() : node) as unknown as Node
      }, get)
    const element = (buffer: Node, index: Node): Node => (buffer as unknown as { element: (index: Node) => Node }).element(index)
    // A statement, never a value: an `If` branch returning a node would become a conditional expression.
    const assign = (buffer: Node, index: Node, value: Node): void => {
      ;(element(buffer, index) as unknown as { assign: (value: Node) => void }).assign(value)
    }

    // The tiles' objects are packed by distance bucket, nearest first: [level 0 alone][crossfade 0–1][level 1 alone]…
    // so each level of detail draws one contiguous run (its own bucket and the crossfades on either side), and the
    // full meshes run for the near objects only. Five kernels: clear the counts, test and count each object per bucket,
    // turn the counts into each bucket's start and each level's draw arguments, place each object, copy the rest.
    const counters = storageOf(() => this.counters, 'uint', true)
    const entryCount = this.entryCount

    this.resetKernel = Fn(() => {
      const entry = globalId.x

      If(entry.lessThan(entryCount), () => {
        atomicStore(element(counters, entry) as never, uint(0))
      })
    })().computeKernel([CHUNK_SIZE])

    const work = storageOf(() => this.work, 'uvec4')
    const chunkCount = this.chunkCount
    const views = storageOf(() => this.views, 'mat4')
    const sourceMatrices = storageOf(() => this.sourceMatrices, 'mat4')
    const sourceInstances = storageOf(() => this.sourceInstances, 'vec4')
    const instances = storageOf(() => this.instances, 'vec4')
    const matrices = storageOf(() => this.matrices, 'mat4')
    const objectSlots = storageOf(() => this.objectSlots, 'uint')
    const [plane0, plane1, plane2, plane3] = planes as [Node<'vec4'>, Node<'vec4'>, Node<'vec4'>, Node<'vec4'>]
    const { fullDensityDistance, maximumDistance, thinningCompensation, radius, shadowReach, crossfade } = uniforms
    const overlapping = uniforms.crossfadesOverlap.greaterThan(0.5)
    const eachObject = (body: (chunk: Node<'uvec4'>, source: Node<'uint'>) => void): ComputeNode =>
      Fn(() => {
        const chunkIndex = workgroupId.x.add(workgroupId.y.mul(MAXIMUM_WORKGROUPS_PER_ROW))
        const chunk = element(work, chunkIndex) as Node<'uvec4'>
        const local = localId.x

        If(chunkIndex.lessThan(chunkCount).and(local.lessThan(chunk.y)), () => body(chunk, chunk.x.add(local) as Node<'uint'>))
      })().computeKernel([CHUNK_SIZE])

    this.classifyKernel = eachObject((chunk, source) => {
      const matrix = element(sourceMatrices, source) as Node<'mat4'>
      const instance = element(sourceInstances, source) as Node<'vec4'>
      const toView = (element(views, chunk.z) as Node<'mat4'>).mul(matrix)
      const center = toView.mul(vec4Of(0, 0, 0, 1)).xyz
      // Its largest scale, metres per metre of the object (the matrix may scale the mesh's units too).
      const scale = max(
        max(toView.mul(vec4Of(1, 0, 0, 0)).xyz.length(), toView.mul(vec4Of(0, 1, 0, 0)).xyz.length()),
        toView.mul(vec4Of(0, 0, 1, 0)).xyz.length(),
      )
      // As `objectFade`: measured from the origin, gone past its own distance, grown past the full density distance.
      const distance = center.length()
      const reach = min(fullDensityDistance.mul(exp2(instance.w)), maximumDistance)
      const growth = pow(max(distance.div(fullDensityDistance), 1), thinningCompensation)
      const extent = max(radius.mul(scale), shadowReach).mul(growth).negate()
      const inside = (plane: Node<'vec4'>) => plane.xyz.dot(center).add(plane.w).greaterThan(extent)
      const visible = distance.lessThan(reach).and(inside(plane0)).and(inside(plane1)).and(inside(plane2)).and(inside(plane3))

      If(visible, () => {
        // As `objectFade`'s crossfade: in level k from `switch − width / 2`, out of level k − 1 from `switch + width / 2`.
        let bucket: Node<'uint'> = uint(0)

        layout.switches.forEach((switchDistance, index) => {
          // A little wider than the shader's (which measures the distance in another order): an object a hair inside
          // a crossfade is drawn by both levels, whose masks still decide, never by neither.
          const half = max(crossfade.mul(switchDistance), 1e-3)
            .mul(0.5 * (1 + 1e-4))
            .add(1e-3)

          bucket = select(distance.greaterThan(switchDistance.sub(half)), uint(2 * index + 1), bucket) as Node<'uint'>
          bucket = select(distance.greaterThan(switchDistance.add(half)), uint(2 * index + 2), bucket) as Node<'uint'>
        })
        const bucketValue = (bucket as unknown as { toVar: () => Node<'uint'> }).toVar()

        atomicAdd(element(counters, chunk.z.mul(counterStride).add(bucketValue)) as never, uint(1))
        assign(objectSlots, source, bucketValue)
      }).Else(() => assign(objectSlots, source, uint(NO_SLOT)))
    })

    const drawArguments = storageOf(() => this.drawArguments, 'uint')
    const starts = storageOf(() => this.starts, 'uint')
    const slotCount = this.slotCount

    this.prefixKernel = Fn(() => {
      const slot = globalId.x

      If(slot.lessThan(slotCount), () => {
        const start = element(starts, slot) as Node<'uint'>
        const base = slot.mul(counterStride)
        // Each bucket's first place in the tile's range, and where its objects end.
        const firsts: Node<'uint'>[] = []
        let running: Node<'uint'> = uint(0)

        for (let bucket = 0; bucket < buckets; bucket++) {
          firsts.push(running)
          atomicStore(element(counters, base.add(buckets + bucket)) as never, start.add(running))
          running = (
            running.add(atomicLoad(element(counters, base.add(bucket)) as never) as unknown as Node<'uint'>) as unknown as { toVar: () => Node<'uint'> }
          ).toVar()
        }

        const total = running
        const entries = slot.mul(levelCount * ARGUMENTS_STRIDE)

        layout.levels.forEach((level, index) => {
          const shadow = layout.shadow && index === levelCount - 1
          // A level draws its own bucket and the crossfades on either side; the contact shadows, every object.
          // With crossfades that overlap (switches close together), an object may show in three levels but sits in one
          // bucket: each level then draws one bucket further on either side.
          const narrowFirst = firsts[Math.max(0, 2 * index - 1)]!
          const wideFirst = firsts[Math.max(0, 2 * index - 3)]!
          const narrowEnd = 2 * index + 2 < buckets ? firsts[2 * index + 2]! : total
          const wideEnd = 2 * index + 4 < buckets ? firsts[2 * index + 4]! : total
          const first = shadow ? uint(0) : (select(overlapping, wideFirst, narrowFirst) as Node<'uint'>)
          const end = shadow ? total : (select(overlapping, wideEnd, narrowEnd) as Node<'uint'>)
          const entry = entries.add(index * ARGUMENTS_STRIDE)

          assign(drawArguments, entry.add(1), end.sub(first))
          assign(drawArguments, entry.add(level.indexed ? 4 : 3), start.add(first))
        })
      })
    })().computeKernel([CHUNK_SIZE])

    this.placeKernel = eachObject((chunk, source) => {
      const bucket = element(objectSlots, source) as Node<'uint'>

      If(bucket.notEqual(uint(NO_SLOT)), () => {
        const target = atomicAdd(element(counters, chunk.z.mul(counterStride).add(buckets).add(bucket)) as never, uint(1)) as unknown as Node<'uint'>

        assign(matrices, target, element(sourceMatrices, source))
        assign(instances, target, element(sourceInstances, source))
        assign(objectSlots, source, target)
      })
    })

    // The other attributes, copied by the slots the culling wrote: in kernels of their own, each within WebGPU's
    // default of 8 storage buffers per stage.
    if (extras) {
      const copy = (body: (source: Node<'uint'>, target: Node<'uint'>) => void): ComputeNode =>
        Fn(() => {
          const chunkIndex = workgroupId.x.add(workgroupId.y.mul(MAXIMUM_WORKGROUPS_PER_ROW))
          const chunk = element(work, chunkIndex) as Node<'uvec4'>
          const local = localId.x

          If(chunkIndex.lessThan(chunkCount).and(local.lessThan(chunk.y)), () => {
            const source = chunk.x.add(local) as Node<'uint'>
            const target = element(objectSlots, source) as Node<'uint'>

            If(target.notEqual(uint(NO_SLOT)), () => body(source, target))
          })
        })().computeKernel([CHUNK_SIZE])

      if (layout.impostor) {
        const up = storageOf(() => this.up, 'vec4')
        const forward = storageOf(() => this.forward, 'vec4')
        const right = storageOf(() => this.right, 'vec4')

        // As `objectAxes`: the matrix's +y (unit) with its length, its +z and +x (unit).
        this.extraKernels.push(
          copy((source, target) => {
            const matrix = element(sourceMatrices, source) as Node<'mat4'>
            const y = matrix.mul(vec4Of(0, 1, 0, 0)).xyz
            const scale = y.length()

            assign(up, target, vec4(y.div(max(scale, 1e-30)), scale))
            // As `objectAxes`, a zero axis stays zero (normalising it would give NaN).
            const z = matrix.mul(vec4Of(0, 0, 1, 0)).xyz
            const x = matrix.mul(vec4Of(1, 0, 0, 0)).xyz

            assign(forward, target, vec4(z.div(max(z.length(), 1e-30)), 0))
            assign(right, target, vec4(x.div(max(x.length(), 1e-30)), 0))
          }),
        )
      }

      if (layout.shadow) {
        const sourceGrounds = storageOf(() => this.sourceGrounds, 'vec4')
        const sourceGroundOffsets = storageOf(() => this.sourceGroundOffsets, 'vec4')
        const grounds = storageOf(() => this.grounds, 'vec4')
        const groundOffsets = storageOf(() => this.groundOffsets, 'vec4')

        this.extraKernels.push(
          copy((source, target) => {
            assign(grounds, target, element(sourceGrounds, source))
            assign(groundOffsets, target, element(sourceGroundOffsets, source))
          }),
        )
      }

      const attributeCount = layout.attributeNames.length

      // Five destinations per kernel, with the slots, the work and the source.
      for (let first = 0; first < attributeCount; first += 5) {
        const sourceAttributes = storageOf(() => this.sourceAttributes, 'float')
        const targets = layout.attributeNames.slice(first, first + 5).map((_, offset) => storageOf(() => this.attributes[first + offset], 'float'))

        this.extraKernels.push(
          copy((source, target) => {
            targets.forEach((buffer, offset) => assign(buffer, target, element(sourceAttributes, source.mul(attributeCount).add(first + offset))))
          }),
        )
      }
    }
  }

  /** Puts a tile's objects in the pool. */
  add(count: number, source: CullingSource, rebind: () => void): CullingHandle {
    const handle = new CullingHandle(this, count, source, rebind)
    let start = this.objects.allocate(count)
    let slot = this.slots.allocate(1)
    const grows = start < 0 || slot < 0

    if (start < 0) {
      this.allocateObjects(Math.max(this.objects.capacity * 2, this.objects.used() + count))
      start = this.objects.allocate(count)
    }

    if (slot < 0) {
      this.allocateSlots(this.slots.capacity * 2)
      slot = this.slots.allocate(1)
    }

    handle.start = start
    handle.slot = slot
    this.handles.add(handle)
    this.writeSource(handle)
    this.writeArguments(handle)
    if (grows) for (const each of this.handles) if (each !== handle) each.rebind()

    return handle
  }

  release(handle: CullingHandle): void {
    if (!this.handles.delete(handle)) return

    this.objects.release(handle.start, handle.count)
    this.slots.release(handle.slot, 1)
  }

  /** Uploads a tile's objects again (moved by the exaggeration). */
  update(handle: CullingHandle): void {
    if (this.handles.has(handle)) this.writeSource(handle)
  }

  /** The byte offset of a tile's level's draw arguments. */
  argumentsOffset(handle: CullingHandle, level: number): number {
    return (handle.slot * this.layout.levels.length + level) * ARGUMENTS_STRIDE * 4
  }

  /** Queues a tile to be culled this frame: its first `count` objects (by rank), seen through `modelView`. */
  queue(handle: CullingHandle, count: number, modelView: Matrix4): void {
    if (count <= 0) return

    const views = this.views.array as Float32Array

    views.set(modelView.elements, handle.slot * 16)
    let work = this.work.array as Uint32Array
    const chunks = Math.ceil(count / CHUNK_SIZE)

    if ((this.workCount + chunks) * 4 > work.length) {
      const grown = new Uint32Array(Math.max(work.length * 2, (this.workCount + chunks) * 4))

      grown.set(work)
      this.work.dispose()
      this.work = new StorageBufferAttribute(grown, 4)
      work = grown
    }

    for (let chunk = 0; chunk < chunks; chunk++) {
      const at = (this.workCount + chunk) * 4

      work[at] = handle.start + chunk * CHUNK_SIZE
      work[at + 1] = Math.min(CHUNK_SIZE, count - chunk * CHUNK_SIZE)
      work[at + 2] = handle.slot
      work[at + 3] = handle.start
    }

    this.workCount += chunks
    if ((this.viewCount + 1) * 16 > this.viewsThisFrame.length) {
      const grown = new Float32Array(this.viewsThisFrame.length * 2)

      grown.set(this.viewsThisFrame)
      this.viewsThisFrame = grown
    }

    this.viewsThisFrame.set(modelView.elements, this.viewCount * 16)
    this.viewCount++
  }

  /** Whether this frame's queue differs from the last one culled; it becomes the last one either way. */
  queueChanged(): boolean {
    const work = (this.work.array as Uint32Array).subarray(0, this.workCount * 4)
    const views = this.viewsThisFrame.subarray(0, this.viewCount * 16)
    let changed = work.length !== this.lastWork.length || views.length !== this.lastViews.length

    for (let index = 0; !changed && index < work.length; index++) changed = work[index] !== this.lastWork[index]

    for (let index = 0; !changed && index < views.length; index++) changed = views[index] !== this.lastViews[index]

    if (changed) {
      this.lastWork = work.slice()
      this.lastViews = views.slice()
    }

    return changed
  }

  queuedChunks(): number {
    return this.workCount
  }

  clearQueue(): void {
    this.workCount = 0
    this.viewCount = 0
  }

  /** This frame's kernels, their buffers uploaded; the queue emptied. */
  collect(kernels: ComputeNode[]): void {
    if (this.workCount === 0) return this.clearQueue()

    for (const { node, get } of this.nodes) node.value = get()

    const work = this.work

    work.clearUpdateRanges()
    work.addUpdateRange(0, this.workCount * 4)
    work.needsUpdate = true
    const views = this.views

    views.clearUpdateRanges()
    views.addUpdateRange(0, this.slots.used() * 16)
    views.needsUpdate = true
    const slots = this.slots.used()
    const entries = slots * 2 * this.buckets

    this.entryCount.value = entries
    this.resetKernel.dispatchSize = [Math.max(1, Math.ceil(entries / CHUNK_SIZE)), 1, 1]
    this.slotCount.value = slots
    this.prefixKernel.dispatchSize = [Math.max(1, Math.ceil(slots / CHUNK_SIZE)), 1, 1]
    this.chunkCount.value = this.workCount
    const dispatch = [Math.min(this.workCount, MAXIMUM_WORKGROUPS_PER_ROW), Math.ceil(this.workCount / MAXIMUM_WORKGROUPS_PER_ROW), 1]

    this.classifyKernel.dispatchSize = dispatch
    this.placeKernel.dispatchSize = dispatch
    kernels.push(this.resetKernel, this.classifyKernel, this.prefixKernel, this.placeKernel)
    for (const kernel of this.extraKernels) {
      kernel.dispatchSize = dispatch
      kernels.push(kernel)
    }

    this.clearQueue()
  }

  /** A geometry drawing a level's objects from this pool: `level`'s own attributes, the pool's per-object ones, indirect. */
  createGeometry(handle: CullingHandle, levelIndex: number, levelGeometry: BufferGeometry, impostor: boolean, shadow: boolean): BufferGeometry {
    const geometry = new BufferGeometry()

    geometry.setIndex(levelGeometry.index)
    for (const [name, value] of Object.entries(levelGeometry.attributes)) geometry.setAttribute(name, value)

    geometry.setAttribute(this.names.instance, this.instances)
    this.layout.attributeNames.forEach((name, index) => geometry.setAttribute(name, this.attributes[index]!))
    if (impostor && this.up !== null) {
      geometry.setAttribute(this.names.up, this.up)
      geometry.setAttribute(this.names.forward, this.forward!)
      geometry.setAttribute(this.names.right, this.right!)
    }

    if (shadow && this.grounds !== null) {
      geometry.setAttribute(this.names.ground, this.grounds)
      geometry.setAttribute(this.names.groundOffset, this.groundOffsets!)
    }

    geometry.setIndirect(this.drawArguments, this.argumentsOffset(handle, levelIndex))

    return geometry
  }

  dispose(): void {
    for (const attribute of this.ownBuffers()) attribute?.dispose()

    this.drawArguments.dispose()
    this.views.dispose()
    this.work.dispose()
    this.resetKernel.dispose()
    this.classifyKernel.dispose()
    this.prefixKernel.dispose()
    this.placeKernel.dispose()
    this.counters.dispose()
    this.starts.dispose()
    for (const kernel of this.extraKernels) kernel.dispose()

    this.handles.clear()
  }

  protected ownBuffers(): (FloatStorage | null)[] {
    return [
      this.sourceInstances,
      this.sourceMatrices,
      this.sourceAttributes,
      this.sourceGrounds,
      this.sourceGroundOffsets,
      this.instances,
      this.matrices,
      ...this.attributes,
      this.up,
      this.forward,
      this.right,
      this.grounds,
      this.groundOffsets,
      this.objectSlots,
    ]
  }

  /** (Re)creates the per-object buffers at `capacity` objects, the tiles' sources copied in. */
  protected allocateObjects(capacity: number): void {
    const previous = this.sourceInstances === undefined ? [] : this.ownBuffers()
    const { attributeNames, impostor, shadow } = this.layout
    const attributeCount = attributeNames.length
    const copy = (old: StorageBufferAttribute | null | undefined, valuesPerObject: number, itemSize = valuesPerObject): StorageBufferAttribute => {
      const array = new Float32Array(capacity * valuesPerObject)

      if (old != null) array.set((old.array as Float32Array).subarray(0, Math.min(old.array.length, array.length)))

      return new StorageBufferAttribute(array, itemSize)
    }

    this.sourceInstances = copy(this.sourceInstances, 4)
    this.sourceMatrices = copy(this.sourceMatrices, 16)
    // Flat (item size 1, read at object × count + index): three pads a storage attribute of item size 3 to 4.
    this.sourceAttributes = attributeCount > 0 ? copy(this.sourceAttributes, attributeCount, 1) : null
    this.sourceGrounds = shadow ? copy(this.sourceGrounds, 4) : null
    this.sourceGroundOffsets = shadow ? copy(this.sourceGroundOffsets, 4) : null
    const destination = (itemSize: number): StorageInstancedBufferAttribute =>
      new StorageInstancedBufferAttribute(new Float32Array(capacity * itemSize), itemSize)

    this.instances = destination(4)
    this.matrices = destination(16)
    this.attributes = attributeNames.map(() => destination(1))
    this.up = impostor ? destination(4) : null
    this.forward = impostor ? destination(4) : null
    this.right = impostor ? destination(4) : null
    this.grounds = shadow ? destination(4) : null
    this.groundOffsets = shadow ? destination(4) : null
    this.objectSlots = new StorageBufferAttribute(new Uint32Array(capacity), 1)
    for (const attribute of previous) attribute?.dispose()

    this.objects.grow(capacity)
  }

  /** (Re)creates the per-tile buffers at `capacity` tiles, the tiles' arguments written again. */
  protected allocateSlots(capacity: number): void {
    const levelCount = this.layout.levels.length
    const views = new Float32Array(capacity * 16)

    if (this.views !== undefined) {
      views.set(this.views.array as Float32Array)
      this.views.dispose()
    }

    this.views = new StorageBufferAttribute(views, 16)
    const drawArguments = new Uint32Array(capacity * levelCount * ARGUMENTS_STRIDE)

    if (this.drawArguments !== undefined) {
      drawArguments.set(this.drawArguments.array as Uint32Array)
      this.drawArguments.dispose()
    }

    this.drawArguments = new IndirectStorageBufferAttribute(drawArguments, 1)
    // Only the GPU writes the counters: new ones start empty (the next frame counts again).
    this.counters?.dispose()
    this.counters = new StorageBufferAttribute(new Uint32Array(capacity * 2 * this.buckets), 1)
    const starts = new Uint32Array(capacity)

    if (this.starts !== undefined) {
      starts.set(this.starts.array as Uint32Array)
      this.starts.dispose()
    }

    this.starts = new StorageBufferAttribute(starts, 1)
    this.slots.grow(capacity)
  }

  /** Writes a tile's objects into its range of the sources, to be uploaded. */
  protected writeSource(handle: CullingHandle): void {
    const { start, count, source } = handle
    const write = (attribute: StorageBufferAttribute | null, values: Float32Array | null, itemSize: number): void => {
      if (attribute === null || values === null) return

      ;(attribute.array as Float32Array).set(values.subarray(0, count * itemSize), start * itemSize)
      attribute.addUpdateRange(start * itemSize, count * itemSize)
      attribute.needsUpdate = true
    }

    write(this.sourceInstances, source.instances, 4)
    write(this.sourceMatrices, source.matrices, 16)
    write(this.sourceAttributes, source.attributes, this.layout.attributeNames.length)
    write(this.sourceGrounds, source.grounds, 4)
    write(this.sourceGroundOffsets, source.groundOffsets, 4)
  }

  /** Writes a tile's draw arguments: each level's count of indices (or vertices), and its range's start. */
  protected writeArguments(handle: CullingHandle): void {
    const array = this.drawArguments.array as Uint32Array

    this.layout.levels.forEach((level, index) => {
      const at = (handle.slot * this.layout.levels.length + index) * ARGUMENTS_STRIDE

      array[at] = level.count
      array[at + 1] = 0
      array[at + 2] = 0
      // drawIndexedIndirect: base vertex, first instance; drawIndirect: first instance, unused.
      array[at + 3] = level.indexed ? 0 : handle.start
      array[at + 4] = level.indexed ? handle.start : 0
    })
    const levels = this.layout.levels.length

    this.drawArguments.addUpdateRange(handle.slot * levels * ARGUMENTS_STRIDE, levels * ARGUMENTS_STRIDE)
    this.drawArguments.needsUpdate = true
    ;(this.starts.array as Uint32Array)[handle.slot] = handle.start
    this.starts.addUpdateRange(handle.slot, 1)
    this.starts.needsUpdate = true
  }
}

const vec4Of = (x: number, y: number, z: number, w: number): Node<'vec4'> => {
  return vec4(x, y, z, w) as unknown as Node<'vec4'>
}
