import {
  atomicAdd,
  atomicLoad,
  atomicStore,
  exp2,
  Fn,
  globalId,
  If,
  localId,
  mat4,
  max,
  min,
  pow,
  select,
  storage,
  uint,
  vec3,
  vec4,
  workgroupId,
} from 'three/tsl'
import type { ComputeNode, Node, StorageBufferAttribute, StorageInstancedBufferAttribute } from 'three/webgpu'

import { ARGUMENTS_STRIDE, AXES_STRIDE, CHUNK_SIZE, MAXIMUM_WORKGROUPS_PER_ROW, NO_SLOT, type CullingLayout, type CullingUniforms } from './cullingShared.js'
import { packAxesNode } from './packedAxes.js'

/** Internal: the buffers of a pool the kernels read and write, by name (swapped when the pool grows). */
type CullingBufferName =
  | 'counters'
  | 'work'
  | 'views'
  | 'sourceAxes'
  | 'sourceInstances'
  | 'instances'
  | 'matrices'
  | 'objectSlots'
  | 'drawArguments'
  | 'starts'
  | 'axes'
  | 'sourceGrounds'
  | 'sourceGroundOffsets'
  | 'grounds'
  | 'groundOffsets'
  | 'sourceAttributes'

/** Internal: a storage node and how to read its pool's current buffer, to rebind it when the pool grows. */
export interface BoundStorage {
  node: { value: unknown }
  get: () => unknown
}

/** Internal: what the kernels of a pool are built from. */
export interface CullingKernelSource {
  layout: CullingLayout
  uniforms: CullingUniforms
  planes: readonly Node<'vec4'>[]
  /** Distance buckets: each level of detail alone, and each crossfade between two (`2 × levels − 1`). */
  buckets: number
  entryCount: Node<'uint'>
  chunkCount: Node<'uint'>
  slotCount: Node<'uint'>
  /** The pool's current buffer of a name. */
  buffer: (name: CullingBufferName) => unknown
  /** The pool's current destination of the app's attribute `index`. */
  attribute: (index: number) => unknown
  /** Where each storage node is recorded, with how to read its buffer. */
  nodes: BoundStorage[]
}

/** Internal: a pool's kernels, in the order they run. */
export interface CullingKernels {
  reset: ComputeNode
  classify: ComputeNode
  prefix: ComputeNode
  place: ComputeNode
  /** The impostor axes, the ground under each object and the app's attributes, copied by the slots the culling wrote. */
  extras: ComputeNode[]
}

type FloatStorage = StorageBufferAttribute | StorageInstancedBufferAttribute
type ObjectBody = (chunk: Node<'uvec4'>, source: Node<'uint'>) => void
type CopyBody = (source: Node<'uint'>, target: Node<'uint'>) => void

const vec4Of = (x: number, y: number, z: number, fourth: number): Node<'vec4'> => {
  return vec4(x, y, z, fourth) as unknown as Node<'vec4'>
}

const element = (buffer: Node, index: Node): Node => (buffer as unknown as { element: (index: Node) => Node }).element(index)

// A statement, never a value: an `If` branch returning a node would become a conditional expression.
const assign = (buffer: Node, index: Node, value: Node): void => {
  ;(element(buffer, index) as unknown as { assign: (value: Node) => void }).assign(value)
}

const toVariable = (node: Node): Node<'uint'> => (node as unknown as { toVar: () => Node<'uint'> }).toVar()

/** Builds the kernels of one pool (the passes: `buildCullingKernels`). */
class CullingKernelBuilder {
  readonly reset: ComputeNode
  readonly classify: ComputeNode
  readonly prefix: ComputeNode
  readonly place: ComputeNode
  protected readonly counterStride: number
  protected readonly counters: Node
  protected readonly work: Node
  protected readonly views: Node
  protected readonly sourceAxes: Node
  protected readonly sourceInstances: Node
  protected readonly instances: Node
  protected readonly matrices: Node
  protected readonly objectSlots: Node
  protected readonly overlapping: Node<'bool'>
  protected readonly drawArguments: Node
  protected readonly starts: Node

  constructor(protected readonly source: CullingKernelSource) {
    this.counterStride = 2 * source.buckets
    // The nodes in the order the kernels first meet them.
    this.counters = this.storageOf('counters', 'uint', true)
    this.reset = this.resetKernel()
    this.work = this.storageOf('work', 'uvec4')
    this.views = this.storageOf('views', 'mat4')
    this.sourceAxes = this.storageOf('sourceAxes', 'float')
    this.sourceInstances = this.storageOf('sourceInstances', 'vec4')
    this.instances = this.storageOf('instances', 'vec4')
    this.matrices = this.storageOf('matrices', 'mat4')
    this.objectSlots = this.storageOf('objectSlots', 'uint')
    this.overlapping = source.uniforms.crossfadesOverlap.greaterThan(0.5) as Node<'bool'>
    this.classify = this.classifyKernel()
    this.drawArguments = this.storageOf('drawArguments', 'uint')
    this.starts = this.storageOf('starts', 'uint')
    this.prefix = this.prefixKernel()
    this.place = this.placeKernel()
  }

  /** A storage node on the pool's buffer of `name`, rebound when the pool grows. */
  storageOf(name: CullingBufferName, type: string, atomic = false): Node {
    return this.bind(() => this.source.buffer(name), type, atomic)
  }

  bind(get: () => unknown, type: string, atomic = false): Node {
    const node = storage(get() as FloatStorage, type as 'float', 0)
    const bound = (atomic ? node.toAtomic() : node) as unknown as Node

    this.source.nodes.push({ node: bound as unknown as { value: unknown }, get })

    return bound
  }

  /** An object's axis `column` (0 to 2: its matrix's columns). */
  axisOf(source: Node<'uint'>, column: number): Node<'vec3'> {
    const first = source.mul(AXES_STRIDE).add(column * 3)

    return vec3(
      element(this.sourceAxes, first) as Node<'float'>,
      element(this.sourceAxes, first.add(1)) as Node<'float'>,
      element(this.sourceAxes, first.add(2)) as Node<'float'>,
    ) as Node<'vec3'>
  }

  /** An object's matrix: its axes, and its origin from its instance. */
  matrixOf(source: Node<'uint'>, instance: Node<'vec4'>): Node<'mat4'> {
    const [x, y, z] = [this.axisOf(source, 0), this.axisOf(source, 1), this.axisOf(source, 2)]

    return mat4(vec4(x, 0), vec4(y, 0), vec4(z, 0), vec4(instance.xyz, 1)) as unknown as Node<'mat4'>
  }

  /** Clears every tile slot's counts. */
  resetKernel(): ComputeNode {
    const { counters } = this
    const { entryCount } = this.source

    return Fn(() => {
      const entry = globalId.x

      If(entry.lessThan(entryCount), () => {
        atomicStore(element(counters, entry) as never, uint(0))
      })
    })().computeKernel([CHUNK_SIZE])
  }

  /** A kernel running `body` for each object queued this frame, one workgroup per chunk. */
  eachObject(body: ObjectBody): ComputeNode {
    const { work } = this
    const { chunkCount } = this.source

    return Fn(() => {
      const chunkIndex = workgroupId.x.add(workgroupId.y.mul(MAXIMUM_WORKGROUPS_PER_ROW))
      const chunk = element(work, chunkIndex) as Node<'uvec4'>
      const local = localId.x

      If(chunkIndex.lessThan(chunkCount).and(local.lessThan(chunk.y)), () => body(chunk, chunk.x.add(local) as Node<'uint'>))
    })().computeKernel([CHUNK_SIZE])
  }

  /** Tests each object against the frustum and its fade distance, and counts it in its distance bucket. */
  classifyKernel(): ComputeNode {
    const { counters, objectSlots, sourceInstances, counterStride, views } = this
    const { fullDensityDistance, maximumDistance, thinningCompensation, radius, shadowReach } = this.source.uniforms
    const [plane0, plane1, plane2, plane3] = this.source.planes as [Node<'vec4'>, Node<'vec4'>, Node<'vec4'>, Node<'vec4'>]

    return this.eachObject((chunk, source) => {
      const instance = element(sourceInstances, source) as Node<'vec4'>
      const toView = (element(views, chunk.z) as Node<'mat4'>).mul(this.matrixOf(source, instance))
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
        const bucketValue = toVariable(this.bucketOf(distance))

        atomicAdd(element(counters, chunk.z.mul(counterStride).add(bucketValue)) as never, uint(1))
        assign(objectSlots, source, bucketValue)
      }).Else(() => assign(objectSlots, source, uint(NO_SLOT)))
    })
  }

  /** The distance bucket of an object, as `objectFade`'s crossfade: in level k from `switch − width / 2`, out of k − 1 from `switch + width / 2`. */
  bucketOf(distance: Node<'float'>): Node<'uint'> {
    const { crossfade } = this.source.uniforms
    let bucket: Node<'uint'> = uint(0)

    this.source.layout.switches.forEach((switchDistance, index) => {
      // A little wider than the shader's (which measures the distance in another order): an object a hair inside
      // a crossfade is drawn by both levels, whose masks still decide, never by neither.
      const half = max(crossfade.mul(switchDistance), 1e-3)
        .mul(0.5 * (1 + 1e-4))
        .add(1e-3)

      bucket = select(distance.greaterThan(switchDistance.sub(half)), uint(2 * index + 1), bucket) as Node<'uint'>
      bucket = select(distance.greaterThan(switchDistance.add(half)), uint(2 * index + 2), bucket) as Node<'uint'>
    })

    return bucket
  }

  /** Turns each tile slot's counts into each bucket's start and each level's draw arguments. */
  prefixKernel(): ComputeNode {
    const { counters, counterStride, starts } = this
    const { buckets, slotCount } = this.source

    return Fn(() => {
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
          running = toVariable(running.add(atomicLoad(element(counters, base.add(bucket)) as never) as unknown as Node<'uint'>))
        }

        this.writeDrawArguments(slot, start, firsts, running)
      })
    })().computeKernel([CHUNK_SIZE])
  }

  /** Each level's draw arguments for a tile slot: the run of buckets it draws, from the buckets' firsts and the total. */
  writeDrawArguments(slot: Node<'uint'>, start: Node<'uint'>, firsts: readonly Node<'uint'>[], total: Node<'uint'>): void {
    const { layout, buckets } = this.source
    const { overlapping } = this
    const levelCount = layout.levels.length
    const entries = slot.mul(levelCount * ARGUMENTS_STRIDE)

    layout.levels.forEach((level, index) => {
      const shadow = layout.shadow && index === levelCount - 1
      // A level draws its own bucket and the crossfades on either side; the contact shadows, every object. With
      // crossfades that overlap, an object may show in three levels but sits in one bucket: one bucket further each side.
      const narrowFirst = firsts[Math.max(0, 2 * index - 1)]!
      const wideFirst = firsts[Math.max(0, 2 * index - 3)]!
      const narrowEnd = 2 * index + 2 < buckets ? firsts[2 * index + 2]! : total
      const wideEnd = 2 * index + 4 < buckets ? firsts[2 * index + 4]! : total
      const first = shadow ? uint(0) : (select(overlapping, wideFirst, narrowFirst) as Node<'uint'>)
      const end = shadow ? total : (select(overlapping, wideEnd, narrowEnd) as Node<'uint'>)
      const entry = entries.add(index * ARGUMENTS_STRIDE)

      assign(this.drawArguments, entry.add(1), end.sub(first))
      assign(this.drawArguments, entry.add(level.indexed ? 4 : 3), start.add(first))
    })
  }

  /** Places each object counted at its bucket's next free place in its tile's range, copying its matrix and instance. */
  placeKernel(): ComputeNode {
    const { counters, objectSlots, sourceInstances, counterStride, instances, matrices } = this
    const { buckets } = this.source

    return this.eachObject((chunk, source) => {
      const bucket = element(objectSlots, source) as Node<'uint'>

      If(bucket.notEqual(uint(NO_SLOT)), () => {
        const target = atomicAdd(element(counters, chunk.z.mul(counterStride).add(buckets).add(bucket)) as never, uint(1)) as unknown as Node<'uint'>

        const instance = element(sourceInstances, source) as Node<'vec4'>

        assign(matrices, target, this.matrixOf(source, instance))
        assign(instances, target, instance)
        assign(objectSlots, source, target)
      })
    })
  }

  /** A kernel running `body` for each object kept this frame, with where the culling placed it. */
  copy(body: CopyBody): ComputeNode {
    const { objectSlots } = this

    return this.eachObject((chunk, source) => {
      const target = element(objectSlots, source) as Node<'uint'>

      If(target.notEqual(uint(NO_SLOT)), () => body(source, target))
    })
  }

  /** The impostor's axes, packed as `packObjectAxes` does on the CPU. */
  axesKernel(): ComputeNode {
    const axes = this.storageOf('axes', 'uvec4')

    return this.copy((source, target) => assign(axes, target, packAxesNode(this.axisOf(source, 0), this.axisOf(source, 1), this.axisOf(source, 2))))
  }

  /** The ground under each object, for the contact shadows. */
  groundKernel(): ComputeNode {
    const sourceGrounds = this.storageOf('sourceGrounds', 'vec4')
    const sourceGroundOffsets = this.storageOf('sourceGroundOffsets', 'vec4')
    const grounds = this.storageOf('grounds', 'vec4')
    const groundOffsets = this.storageOf('groundOffsets', 'vec4')

    return this.copy((source, target) => {
      assign(grounds, target, element(sourceGrounds, source))
      assign(groundOffsets, target, element(sourceGroundOffsets, source))
    })
  }

  /** Five of the app's attributes from `first` on per kernel, with the slots, the work and the source. */
  attributeKernel(first: number): ComputeNode {
    const attributeCount = this.source.layout.attributeNames.length
    const sourceAttributes = this.storageOf('sourceAttributes', 'float')
    const targets: Node[] = []

    for (let offset = 0; offset < Math.min(5, attributeCount - first); offset++) targets.push(this.bind(() => this.source.attribute(first + offset), 'float'))

    return this.copy((source, target) => {
      targets.forEach((buffer, offset) => assign(buffer, target, element(sourceAttributes, source.mul(attributeCount).add(first + offset))))
    })
  }
}

/**
 * Internal: builds a pool's kernels. The objects are packed by distance bucket, nearest first ([level 0][crossfade 0–1][level 1]…),
 * so each level of detail draws one contiguous run: clear the counts, test and count each object per bucket, turn the counts
 * into each bucket's start and each level's draw arguments, place each object, copy the rest.
 * @internal
 */
export const buildCullingKernels = (source: CullingKernelSource): CullingKernels => {
  const builder = new CullingKernelBuilder(source)
  const extras: ComputeNode[] = []
  const { layout } = source

  // In kernels of their own, each within WebGPU's default of 8 storage buffers per stage.
  if (layout.impostor) extras.push(builder.axesKernel())

  if (layout.shadow) extras.push(builder.groundKernel())

  for (let first = 0; first < layout.attributeNames.length; first += 5) extras.push(builder.attributeKernel(first))

  return { reset: builder.reset, classify: builder.classify, prefix: builder.prefix, place: builder.place, extras }
}
