import { BufferGeometry, type Matrix4 } from 'three'
import { uniform } from 'three/tsl'
import {
  IndirectStorageBufferAttribute,
  StorageBufferAttribute,
  type ComputeNode,
  type Node,
  type StorageInstancedBufferAttribute,
  type WebGPURenderer,
} from 'three/webgpu'

import { buildCullingKernels, type BoundStorage } from './cullingKernels.js'
import {
  ARGUMENTS_STRIDE,
  AXES_STRIDE,
  CHUNK_SIZE,
  MAXIMUM_WORKGROUPS_PER_ROW,
  RangeAllocator,
  type CullingAttributeNames,
  type CullingLayout,
  type CullingSource,
  type CullingUniforms,
} from './cullingShared.js'
import { gpuOnlyAttribute } from './gpuOnlyAttribute.js'

/** Internal: a level of detail's geometry for `CullingPool.createGeometry`. */
export interface CullingLevelGeometry {
  geometry: BufferGeometry
  /** Whether it is an impostor: it reads each object's axes. */
  impostor: boolean
  /** Whether it is the contact shadows: it reads the ground under each object. */
  shadow: boolean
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
    /** Called when the pool's buffers were replaced: the tile's meshes take the new ones. */
    readonly rebind: (handle: CullingHandle) => void,
  ) {}
}

/** Internal: what every pool of a scatter's culling shares. */
export interface CullingPoolContext {
  readonly renderer: WebGPURenderer
  readonly uniforms: CullingUniforms
  readonly planes: readonly Node<'vec4'>[]
  readonly names: CullingAttributeNames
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

  // Sources: the tiles' objects as placed, their only copy on the CPU (read by the culling, and by queries).
  protected sourceInstances!: StorageBufferAttribute
  /** Flat, `AXES_STRIDE` floats per object. */
  protected sourceAxes!: StorageBufferAttribute
  protected sourceAttributes: StorageBufferAttribute | null = null
  protected sourceGrounds: StorageBufferAttribute | null = null
  protected sourceGroundOffsets: StorageBufferAttribute | null = null
  // Destinations: the objects drawn, packed per tile from its range's start (bound to the tiles' meshes), on the GPU alone.
  instances!: StorageInstancedBufferAttribute
  matrices!: StorageInstancedBufferAttribute
  attributes: StorageInstancedBufferAttribute[] = []
  /** An impostor's axes, packed: see `packedAxes.ts`. */
  axes: StorageInstancedBufferAttribute | null = null
  grounds: StorageInstancedBufferAttribute | null = null
  groundOffsets: StorageInstancedBufferAttribute | null = null
  /** Per source object: its distance bucket once tested, then where it was packed this frame (`NO_SLOT`: culled). */
  protected objectSlots!: StorageInstancedBufferAttribute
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
  protected lastWorkLength = 0
  protected lastViews = new Float32Array(0)
  protected lastViewsLength = 0
  protected viewsThisFrame = new Float32Array(64 * 16)
  protected viewCount = 0

  // The kernels' buffers, swapped when the pool grows.
  protected readonly nodes: BoundStorage[] = []
  protected readonly entryCount = uniform(0, 'uint') as unknown as Node<'uint'> & { value: number }
  /** Chunks queued this frame: the dispatch spans rows of up to `MAXIMUM_WORKGROUPS_PER_ROW` workgroups. */
  protected readonly chunkCount = uniform(0, 'uint') as unknown as Node<'uint'> & { value: number }
  /** Tile slots in use: the prefix kernel runs over each. */
  protected readonly slotCount = uniform(0, 'uint') as unknown as Node<'uint'> & { value: number }
  /** Distance buckets: each level of detail alone, and each crossfade between two (`2 × levels − 1`). */
  protected readonly buckets: number
  protected readonly resetKernel: ComputeNode
  protected readonly classifyKernel: ComputeNode
  protected readonly prefixKernel: ComputeNode
  protected readonly placeKernel: ComputeNode
  protected readonly extraKernels: ComputeNode[]
  /** The kernels' workgroup counts (x, y, z), updated each frame in place: the classify, place and extra kernels share one. */
  protected readonly resetDispatch = [1, 1, 1]
  protected readonly prefixDispatch = [1, 1, 1]
  protected readonly chunkDispatch = [1, 1, 1]

  constructor(
    readonly layout: CullingLayout,
    protected readonly context: CullingPoolContext,
  ) {
    const { uniforms, planes } = context
    const meshLevels = layout.levels.length - (layout.shadow ? 1 : 0)

    this.buckets = 2 * meshLevels - 1
    this.allocateObjects(1024)
    this.allocateSlots(32)
    this.work = new StorageBufferAttribute(new Uint32Array(64 * 4), 4)
    const kernels = buildCullingKernels({
      layout,
      uniforms,
      planes,
      buckets: this.buckets,
      entryCount: this.entryCount,
      chunkCount: this.chunkCount,
      slotCount: this.slotCount,
      buffer: name => this[name],
      attribute: index => this.attributes[index],
      nodes: this.nodes,
    })

    this.resetKernel = kernels.reset
    this.classifyKernel = kernels.classify
    this.prefixKernel = kernels.prefix
    this.placeKernel = kernels.place
    this.extraKernels = kernels.extras
    this.resetKernel.dispatchSize = this.resetDispatch
    this.prefixKernel.dispatchSize = this.prefixDispatch
    this.classifyKernel.dispatchSize = this.chunkDispatch
    this.placeKernel.dispatchSize = this.chunkDispatch
    for (const kernel of this.extraKernels) kernel.dispatchSize = this.chunkDispatch
  }

  /** Copies a tile's objects into the pool. */
  add(count: number, source: CullingSource, rebind: (handle: CullingHandle) => void): CullingHandle {
    const handle = new CullingHandle(this, count, rebind)
    let start = this.objects.allocate(count)
    let slot = this.slots.allocate(1)
    const grows = start < 0 || slot < 0

    if (start < 0) {
      this.allocateObjects(Math.max(Math.ceil(this.objects.capacity * 1.5), this.objects.used() + count))
      start = this.objects.allocate(count)
    }

    if (slot < 0) {
      this.allocateSlots(this.slots.capacity * 2)
      slot = this.slots.allocate(1)
    }

    handle.start = start
    handle.slot = slot
    this.handles.add(handle)
    this.writeSource(handle, source)
    this.writeArguments(handle)
    if (grows) for (const each of this.handles) if (each !== handle) each.rebind(each)

    return handle
  }

  release(handle: CullingHandle): void {
    if (!this.handles.delete(handle)) return

    this.objects.release(handle.start, handle.count)
    this.slots.release(handle.slot, 1)
  }

  /** A tile's origins and ranks in the pool (4 per object): a view, replaced when the pool grows. */
  instancesOf({ start, count }: CullingHandle): Float32Array {
    return (this.sourceInstances.array as Float32Array).subarray(start * 4, (start + count) * 4)
  }

  /** A tile's axes in the pool (`AXES_STRIDE` per object): a view, replaced when the pool grows. */
  axesOf({ start, count }: CullingHandle): Float32Array {
    return (this.sourceAxes.array as Float32Array).subarray(start * AXES_STRIDE, (start + count) * AXES_STRIDE)
  }

  /** Uploads a tile's origins again, written through `instancesOf` (moved by the exaggeration). */
  updateInstances(handle: CullingHandle): void {
    if (this.handles.has(handle)) this.upload(this.sourceInstances, handle, 4)
  }

  /** The byte offset of a tile's level's draw arguments. */
  argumentsOffset(handle: CullingHandle, level: number): number {
    return (handle.slot * this.layout.levels.length + level) * ARGUMENTS_STRIDE * 4
  }

  /**
   * Queues a tile to be culled this frame: its first `count` objects (by rank), seen through `modelView`.
   * @hot
   */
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

  /**
   * Whether this frame's queue differs from the last one culled; it becomes the last one either way.
   * @hot
   */
  queueChanged(): boolean {
    const work = this.work.array as Uint32Array
    const views = this.viewsThisFrame
    const workLength = this.workCount * 4
    const viewsLength = this.viewCount * 16
    let changed = workLength !== this.lastWorkLength || viewsLength !== this.lastViewsLength

    for (let index = 0; !changed && index < workLength; index++) changed = work[index] !== this.lastWork[index]

    for (let index = 0; !changed && index < viewsLength; index++) changed = views[index] !== this.lastViews[index]

    if (changed) this.keepQueue(work, workLength, views, viewsLength)

    return changed
  }

  /**
   * Copies this frame's queue into the arrays of the last one, which only grow: a moving camera changes it every frame.
   * @hot
   */
  protected keepQueue(work: Uint32Array, workLength: number, views: Float32Array, viewsLength: number): void {
    if (this.lastWork.length < workLength) this.lastWork = new Uint32Array(work.length)

    if (this.lastViews.length < viewsLength) this.lastViews = new Float32Array(views.length)

    for (let index = 0; index < workLength; index++) this.lastWork[index] = work[index]!

    for (let index = 0; index < viewsLength; index++) this.lastViews[index] = views[index]!

    this.lastWorkLength = workLength
    this.lastViewsLength = viewsLength
  }

  /** @hot */
  queuedChunks(): number {
    return this.workCount
  }

  /** @hot */
  clearQueue(): void {
    this.workCount = 0
    this.viewCount = 0
  }

  /**
   * This frame's kernels, their buffers uploaded; the queue emptied.
   * @hot
   */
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
    this.resetDispatch[0] = Math.max(1, Math.ceil(entries / CHUNK_SIZE))
    this.slotCount.value = slots
    this.prefixDispatch[0] = Math.max(1, Math.ceil(slots / CHUNK_SIZE))
    this.chunkCount.value = this.workCount
    this.chunkDispatch[0] = Math.min(this.workCount, MAXIMUM_WORKGROUPS_PER_ROW)
    this.chunkDispatch[1] = Math.ceil(this.workCount / MAXIMUM_WORKGROUPS_PER_ROW)
    kernels[kernels.length] = this.resetKernel
    kernels[kernels.length] = this.classifyKernel
    kernels[kernels.length] = this.prefixKernel
    kernels[kernels.length] = this.placeKernel
    for (const kernel of this.extraKernels) kernels[kernels.length] = kernel

    this.clearQueue()
  }

  /** A geometry drawing a level's objects from this pool: `level`'s own attributes, the pool's per-object ones, indirect. */
  createGeometry(handle: CullingHandle, levelIndex: number, level: CullingLevelGeometry): BufferGeometry {
    const { geometry: levelGeometry, impostor, shadow } = level
    const geometry = new BufferGeometry()

    geometry.setIndex(levelGeometry.index)
    for (const [name, value] of Object.entries(levelGeometry.attributes)) geometry.setAttribute(name, value)

    geometry.setAttribute(this.context.names.instance, this.instances)
    this.layout.attributeNames.forEach((name, index) => geometry.setAttribute(name, this.attributes[index]!))
    if (impostor && this.axes !== null) geometry.setAttribute(this.context.names.axes, this.axes)

    if (shadow && this.grounds !== null) {
      geometry.setAttribute(this.context.names.ground, this.grounds)
      geometry.setAttribute(this.context.names.groundOffset, this.groundOffsets!)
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
      this.sourceAxes,
      this.sourceAttributes,
      this.sourceGrounds,
      this.sourceGroundOffsets,
      this.instances,
      this.matrices,
      ...this.attributes,
      this.axes,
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
    // Flat (item size 1, read at object × count + index): three pads a storage attribute of item size 3 to 4.
    this.sourceAxes = copy(this.sourceAxes, AXES_STRIDE, 1)
    this.sourceAttributes = attributeCount > 0 ? copy(this.sourceAttributes, attributeCount, 1) : null
    this.sourceGrounds = shadow ? copy(this.sourceGrounds, 4) : null
    this.sourceGroundOffsets = shadow ? copy(this.sourceGroundOffsets, 4) : null
    const destination = (itemSize: number): StorageInstancedBufferAttribute => gpuOnlyAttribute(this.context.renderer, capacity, itemSize)

    this.instances = destination(4)
    this.matrices = destination(16)
    this.attributes = attributeNames.map(() => destination(1))
    this.axes = impostor ? gpuOnlyAttribute(this.context.renderer, capacity, 4, Uint32Array) : null
    this.grounds = shadow ? destination(4) : null
    this.groundOffsets = shadow ? destination(4) : null
    this.objectSlots = gpuOnlyAttribute(this.context.renderer, capacity, 1, Uint32Array)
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
  protected writeSource(handle: CullingHandle, source: CullingSource): void {
    const { start, count } = handle
    const write = (attribute: StorageBufferAttribute | null, values: Float32Array | null, itemSize: number): void => {
      if (attribute === null || values === null) return

      ;(attribute.array as Float32Array).set(values.subarray(0, count * itemSize), start * itemSize)
      this.upload(attribute, handle, itemSize)
    }
    const { matrices } = source
    const axes = this.sourceAxes.array as Float32Array

    for (let index = 0; index < count; index++) {
      for (let value = 0; value < AXES_STRIDE; value++) {
        // Past each column's fourth number, a zero.
        axes[(start + index) * AXES_STRIDE + value] = matrices[index * 16 + value + Math.floor(value / 3)]!
      }
    }

    this.upload(this.sourceAxes, handle, AXES_STRIDE)

    write(this.sourceInstances, source.instances, 4)
    write(this.sourceAttributes, source.attributes, this.layout.attributeNames.length)
    write(this.sourceGrounds, source.grounds, 4)
    write(this.sourceGroundOffsets, source.groundOffsets, 4)
  }

  /** Marks a tile's range of a source to be uploaded. */
  protected upload(attribute: StorageBufferAttribute, { start, count }: CullingHandle, itemSize: number): void {
    attribute.addUpdateRange(start * itemSize, count * itemSize)
    attribute.needsUpdate = true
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
