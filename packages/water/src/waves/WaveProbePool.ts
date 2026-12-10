import { Vector2, Vector3 } from 'three'
import { float, Fn, instancedArray, instanceIndex, vec4 } from 'three/tsl'
import type { ComputeNode, Node, StorageBufferNode, WebGPURenderer } from 'three/webgpu'

import { ComputeCompilation } from './computeCompilation.js'
import type { WaveMesh } from './WaveMesh.js'
import type { WaveSurface } from './WaveSurface.js'

/**
 * Rounds of the fixed point that finds which point of the plane the choppy waves moved over the probe: each divides the
 * error by about the waves' steepness, so three leave well under a millimetre on any sea that does not fold over.
 */
export const WAVE_PROBE_ITERATIONS = 3

/**
 * Ranges of slots in one buffer: first fit over the freed ranges, else at the end. A live range never moves, so a
 * reading in flight still finds its probe's slots; freed neighbours merge, and a range freed at the end shortens it.
 * @example
 * import { WaveProbeSlots } from '@earthkit/water'
 *
 * const slots = new WaveProbeSlots()
 * const first = slots.allocate(4)
 * const second = slots.allocate(16)
 * // The freed range is reused first.
 * slots.free(first, 4)
 * const reused = slots.allocate(2)
 */
export class WaveProbeSlots {
  /** One past the last slot in use. */
  extent = 0
  /** Freed ranges below `extent`, by start, none touching another or the end. */
  protected readonly freeRanges: Array<{ start: number; length: number }> = []

  /** Takes `length` slots and returns the first. */
  allocate(length: number): number {
    if (!Number.isInteger(length) || length < 1) throw new Error(`WaveProbeSlots: length must be a whole number of 1 or more, got ${length}.`)

    const ranges = this.freeRanges

    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index]!

      if (range.length < length) continue

      const start = range.start

      range.start += length
      range.length -= length
      if (range.length === 0) ranges.splice(index, 1)

      return start
    }

    const start = this.extent

    this.extent += length

    return start
  }

  /** Gives back the `length` slots from `start`, as `allocate` returned them. */
  free(start: number, length: number): void {
    const ranges = this.freeRanges
    let index = 0

    while (index < ranges.length && ranges[index]!.start < start) index++

    const before = ranges[index - 1]
    const after = ranges[index]
    let range: { start: number; length: number }

    if (before !== undefined && before.start + before.length === start) {
      before.length += length
      range = before
      index--
    } else {
      range = { start, length }
      ranges.splice(index, 0, range)
    }

    if (range.start + range.length === after?.start) {
      range.length += after.length
      ranges.splice(index + 1, 1)
    }

    if (range.start + range.length === this.extent) {
      this.extent = range.start
      ranges.splice(index, 1)
    }
  }
}

/** What a probe gives the pool: its slots, and how to fill and read them. */
export interface WaveProbePoolMember {
  /** Writes the points' places on the plane from `offset` (x, y per point) and returns how many; 0 skips the probe. */
  writeTargets(targets: Float32Array, offset: number): number
  /** Bumped when a reading taken before must be dropped (new points, dispose). */
  readonly version: number
  /** Reads its points' readings from `offset` (4 per point). */
  read(readings: Float32Array, offset: number): void
  /** The sea is drawn flat: its samples say so. */
  setFlat(): void
}

interface PoolResources {
  size: number
  targets: StorageBufferNode<'vec2'>
  readings: StorageBufferNode<'vec4'>
  kernel: ComputeNode
}

/**
 * The probes of one sea in one pair of buffers: each probe holds a slice of slots, and one dispatch and one read-back a
 * frame serve them all, however many boats float. At most one reading is in flight; it lands for every probe at once.
 * `Water` owns one; a probe made on its own makes its own.
 * @example
 * import { Water, WaveProbe, WaveProbePool } from '@earthkit/water'
 *
 * const water = new Water({ preset: 'open-ocean', waves: true, waveMesh: true })
 * earth.addPlugin(water)
 *
 * // `Water` owns one pool for all its probes; a pool of your own serves probes made with it.
 * const pool = new WaveProbePool(water.waveSurface, water.waveMesh)
 * const probe = new WaveProbe(water.waveSurface, water.waveMesh, { capacity: 4 }, undefined, pool)
 * probe.setPoints([[0.19, 49.71]])
 */
export class WaveProbePool {
  protected readonly surface: WaveSurface
  protected readonly mesh: WaveMesh
  protected readonly slots = new WaveProbeSlots()
  protected readonly members = new Map<WaveProbePoolMember, { offset: number; length: number }>()
  protected resources: PoolResources | null = null
  /** The kernel compiles in the background before the first reading (after each growth): the samples wait meanwhile. */
  protected readonly compilation: ComputeCompilation
  /** Buffers replaced while a reading was in flight: freed once it lands. */
  protected readonly retired: PoolResources[] = []
  protected pending = false
  /** The members, slots and versions of the reading in flight, reused. */
  protected readonly inFlightMembers: WaveProbePoolMember[] = []
  protected readonly inFlightOffsets: number[] = []
  protected readonly inFlightVersions: number[] = []
  protected disposed = false

  constructor(surface: WaveSurface, mesh: WaveMesh) {
    this.surface = surface
    this.mesh = mesh
    this.compilation = new ComputeCompilation(surface.compilationHooks)
  }

  /** Gives `member` `length` slots and returns the first. The buffers grow (to at least twice their size) when it needs. */
  add(member: WaveProbePoolMember, length: number): number {
    if (this.disposed) throw new Error('WaveProbePool: it was disposed.')

    const offset = this.slots.allocate(length)

    this.members.set(member, { offset, length })
    const extent = this.slots.extent
    const current = this.resources

    if (current === null || current.size < extent) {
      this.resources = this.createResources(current === null ? extent : Math.max(extent, current.size * 2))
      if (current !== null) {
        // A reading in flight reads the old buffer: its slots did not move.
        if (this.pending) this.retired.push(current)
        else this.compilation.afterCompile(() => disposeResources(current))
      }
    }

    return offset
  }

  /** Frees `member`'s slots: a reading in flight no longer lands on it. */
  remove(member: WaveProbePoolMember): void {
    const slice = this.members.get(member)

    if (slice === undefined) return

    this.members.delete(member)
    this.slots.free(slice.offset, slice.length)
  }

  /** The pool's compute node, sized for every probe: for GPU timings. */
  get computeNode(): ComputeNode | null {
    return this.resources?.kernel ?? null
  }

  /** The probes' targets, x and y per slot. */
  get targets(): Float32Array | null {
    return (this.resources?.targets.value.array as Float32Array | undefined) ?? null
  }

  /** Dispatches one reading for every probe with points and starts reading it back, unless one is still in flight. */
  update(renderer: WebGPURenderer | undefined): void {
    const resources = this.resources

    if (this.disposed || resources === null || this.members.size === 0) return

    // Compiled in the background from the first frame with probes, even while the mesh does not draw yet.
    const compiled = renderer !== undefined && this.compilation.ready(renderer, resources.kernel)

    if (renderer === undefined || this.surface.compute === null || this.mesh.active.value === 0 || this.surface.planePosition(origin, scratchPlane) === null) {
      // Nothing displaces the sea: it is drawn flat.
      for (const member of this.members.keys()) member.setFlat()

      return
    }

    if (this.pending || !compiled) return

    const targets = resources.targets.value.array as Float32Array
    const members = this.inFlightMembers
    const offsets = this.inFlightOffsets
    const versions = this.inFlightVersions

    members.length = 0
    offsets.length = 0
    versions.length = 0
    for (const [member, { offset }] of this.members) {
      if (member.writeTargets(targets, offset) === 0) continue

      members.push(member)
      offsets.push(offset)
      versions.push(member.version)
    }

    if (members.length === 0) return

    resources.targets.value.needsUpdate = true
    void renderer.compute(resources.kernel)
    this.pending = true
    renderer
      .getArrayBufferAsync(resources.readings.value)
      .then(buffer => {
        const readings = new Float32Array(buffer)

        for (let index = 0; index < members.length; index++) {
          const member = members[index]!

          if (member.version === versions[index] && this.members.has(member)) member.read(readings, offsets[index]!)
        }
      })
      .catch(() => {
        // A lost device or a disposed buffer: the next frame tries again.
      })
      .finally(() => {
        this.pending = false
        for (const old of this.retired) disposeResources(old)

        this.retired.length = 0
      })
  }

  /** Frees the GPU buffers. */
  dispose(): void {
    if (this.disposed) return

    this.disposed = true
    this.members.clear()
    const resources = this.resources

    if (resources !== null) this.compilation.afterCompile(() => disposeResources(resources))

    this.resources = null
    for (const old of this.retired) disposeResources(old)

    this.retired.length = 0
  }

  protected createResources(size: number): PoolResources {
    const mesh = this.mesh
    const targets = instancedArray(size, 'vec2')
    const readings = instancedArray(size, 'vec4')
    const kernel = Fn(() => {
      const target = targets.element(instanceIndex).toVar() as unknown as Node<'vec2'>
      // x0 + D(x0) = target: the plane's point the waves moved over the probe.
      let origin: Node<'vec2'> = target

      for (let round = 0; round < WAVE_PROBE_ITERATIONS; round++) {
        origin = target.sub(mesh.sampleSurface(origin).displacement.xy).toVar() as unknown as Node<'vec2'>
      }

      const { heightAboveSeaMeters, slope, water } = mesh.sampleSurface(origin)

      // 1 once written over water, 2 over land.
      readings.element(instanceIndex).assign(vec4(heightAboveSeaMeters, slope.x, slope.y, water.lessThan(0.5).select(float(2), float(1))))
    })().compute(size)

    return { size, targets, readings, kernel }
  }
}

const disposeResources = ({ kernel, targets, readings }: PoolResources): void => {
  kernel.dispose()
  targets.value.dispose()
  readings.value.dispose()
}

/** Any point: `planePosition` is null only while the surface is not laid. */
const origin = new Vector3()
const scratchPlane = new Vector2()
