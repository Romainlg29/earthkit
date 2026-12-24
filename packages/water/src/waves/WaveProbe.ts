import type { GeographicTuple } from '@earthkit/globe'
import { Vector2, Vector3 } from 'three'
import type { ComputeNode, WebGPURenderer } from 'three/webgpu'

import type { WaveMesh } from './WaveMesh.js'
import { WaveProbePool, type WaveProbePoolMember } from './WaveProbePool.js'
import { earthCenteredFromGeographic, eastNorthAt } from './waveGeodesy.js'
import { type WaveSurface } from './WaveSurface.js'

/** Probes a `WaveProbe` holds unless told otherwise. */
export const WAVE_PROBE_CAPACITY = 16
export { WAVE_PROBE_ITERATIONS } from './WaveProbePool.js'
/**
 * How far a point may move in one `setPoints` and keep its last reading (marked ready) until the next lands, metres: a
 * boat's travel in a frame or two, well under a wave's length. Farther, it starts afresh.
 */
export const WAVE_PROBE_KEPT_READING_METERS = 10

/** A point on the sea to sample: `[longitudeDegrees, latitudeDegrees]` (WGS84). A height, if given, is ignored: the surface is read at the point. */
export type WaveProbePoint = GeographicTuple

/** The sea's surface over a probe's point, as the wave mesh draws it. */
export interface WaveProbeSample {
  /** The surface's height above the WGS84 ellipsoid, metres: sea level plus the wave. */
  heightMeters: number
  /** The surface's height above sea level, metres: the wave's, plus a lake's level where it lies off sea level. */
  waveHeightMeters: number
  /** False where the terrain draws land at the point (or off screen, where no tile is drawn): no waves then, and the height is the nearest water's level. */
  onWater: boolean
  /** The surface's normal in the point's own east-north-up frame (x east, y north, z up), as a `Anchor`'s. */
  normal: Vector3
  /** Whether the sample comes from the waves: false until the first reading after `setPoints` with a new number of points lands. */
  ready: boolean
}

/** How many points a probe samples. */
export interface WaveProbeOptions {
  /** How many points it can sample at once. Default: `WAVE_PROBE_CAPACITY`. */
  capacity?: number
}

/** What `new WaveProbe` takes besides its surface and mesh: `WaveProbeOptions`, the buffers to share and a disposal callback. */
export interface WaveProbeConstructorOptions extends WaveProbeOptions {
  /** The buffers to share with other probes on the same sea (`Water` passes its own); without one, it makes its own. */
  pool?: WaveProbePool
  /** Called when it is disposed, with it. */
  onDispose?: (probe: WaveProbe) => void
}

/** The pool's view of a probe, whose version the probe bumps. */
interface ProbePoolMember extends WaveProbePoolMember {
  version: number
}

/**
 * Samples the sea's surface at a few points, to float a boat on the waves: a compute pass reads the GPU's wave textures
 * as the wave mesh does (first finding which point of the plane the choppy waves moved over the probe), so it returns what
 * is drawn. Readings land one or two frames late; read `samples` each frame. The probes of one `Water` share one dispatch
 * and read-back. Without the GPU path (WebGL2) or while the mesh is hidden, the samples are flat sea, without a dispatch.
 * Create it with `water.createProbe()`, which updates it every frame; `dispose` stops it.
 * @example
 * import { Water } from '@earthkit/water'
 *
 * const water = new Water({ preset: 'open-ocean', waves: true, waveMesh: true })
 * earth.addPlugin(water)
 *
 * const probe = water.createProbe({ capacity: 4 })
 * probe.setPoints([[0.19, 49.71]])
 * // Each frame: the sample lags a frame or two and is `ready` once a reading landed.
 * const sample = probe.samples[0]
 * const heightMeters = sample?.ready === true ? sample.heightMeters : null
 * probe.dispose()
 */
export class WaveProbe {
  readonly capacity: number
  /** One per point given to `setPoints`, in its order. */
  readonly samples: WaveProbeSample[] = []
  protected readonly surface: WaveSurface
  protected readonly mesh: WaveMesh
  protected readonly points: Array<[longitudeDegrees: number, latitudeDegrees: number]> = []
  /** Per point, its east, north and up in ECEF. */
  protected readonly frames: Array<{ east: Vector3; north: Vector3; up: Vector3 }> = []
  protected readonly earthCentered: Vector3[] = []
  /** Scratch: the points as last converted, for the change check of `setPoints`. */
  protected readonly converted: Vector3[] = []
  /**
   * The buffers its points' slots are in, and the dispatch that fills them: per slot, its point on the wave plane in, and
   * height above sea level, slope east, slope north, then 1 once written over water, 2 over land, out.
   */
  protected readonly pool: WaveProbePool
  /** Whether it made `pool` itself (and frees it). */
  protected readonly ownsPool: boolean
  /** What the pool calls: its slots' targets, readings and flat sea; its `version` is `pointsVersion`. */
  protected readonly member: ProbePoolMember
  /** The first of its slots in the pool. */
  protected readonly offset: number
  protected computeNodeValue: ComputeNode
  protected disposed = false
  protected readonly onDispose: (probe: WaveProbe) => void

  constructor(surface: WaveSurface, mesh: WaveMesh, { capacity = WAVE_PROBE_CAPACITY, pool, onDispose = () => {} }: WaveProbeConstructorOptions = {}) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 4096) {
      throw new Error(`WaveProbe: capacity must be a whole number from 1 to 4096, got ${capacity}.`)
    }

    this.surface = surface
    this.mesh = mesh
    this.capacity = capacity
    this.onDispose = onDispose
    this.ownsPool = pool === undefined
    this.pool = pool ?? new WaveProbePool(surface, mesh)
    this.member = {
      version: 0,
      writeTargets: (targets, offset) => this.writeTargets(targets, offset),
      read: (readings, offset) => this.read(readings, offset),
      setFlat: () => {
        for (const sample of this.samples) setFlat(sample, this.surface.seaLevelMeters)
      },
    }
    this.offset = this.pool.add(this.member, capacity)
    this.computeNodeValue = this.pool.computeNode!
  }

  /**
   * The points to sample, at most `capacity`. Points that moved under `WAVE_PROBE_KEPT_READING_METERS` each (a moving
   * boat, every frame) keep their last reading until one taken at the new place lands, a frame or two later; otherwise
   * (a new number of points, or one moved farther) their samples start flat (`ready` false) until the next reading lands.
   */
  setPoints(points: ReadonlyArray<WaveProbePoint>): void {
    if (this.disposed) throw new Error('WaveProbe: it was disposed; create another with `water.createProbe()`.')

    if (points.length > this.capacity) {
      throw new Error(`WaveProbe: ${points.length} points given, but it holds ${this.capacity}; create it with a larger \`capacity\`.`)
    }

    for (let index = 0; index < points.length; index++) {
      const longitudeDegrees = points[index]![0]
      const latitudeDegrees = points[index]![1]

      if (!Number.isFinite(longitudeDegrees) || !Number.isFinite(latitudeDegrees)) {
        throw new Error(`WaveProbe: points need finite [longitudeDegrees, latitudeDegrees], got [${longitudeDegrees}, ${latitudeDegrees}].`)
      }
    }

    // The ECEF position of each point is converted once here and kept when the points moved only a little.
    let moved = points.length === this.points.length

    for (let index = 0; moved && index < points.length; index++) {
      const point = points[index]!
      const converted = (this.converted[index] ??= new Vector3())

      moved = earthCenteredFromGeographic(point[0], point[1], 0, converted).distanceTo(this.earthCentered[index]!) < WAVE_PROBE_KEPT_READING_METERS
    }

    if (moved) {
      // In place: no allocation for a probe that moves every frame.
      for (let index = 0; index < points.length; index++) {
        const point = this.points[index]!

        point[0] = points[index]![0]
        point[1] = points[index]![1]
        eastNorthAt(this.earthCentered[index]!.copy(this.converted[index]!), this.frames[index])
      }

      // A reading in flight still lands: taken a few metres back, as late as any.
      return
    }

    this.points.length = 0
    this.frames.length = 0
    this.earthCentered.length = 0
    this.samples.length = 0
    for (const [longitudeDegrees, latitudeDegrees] of points) {
      this.points.push([longitudeDegrees, latitudeDegrees])
      const position = earthCenteredFromGeographic(longitudeDegrees, latitudeDegrees, 0, new Vector3())

      this.earthCentered.push(position)
      this.frames.push(eastNorthAt(position))
      this.samples.push({ heightMeters: this.surface.seaLevelMeters, waveHeightMeters: 0, onWater: true, normal: new Vector3(0, 0, 1), ready: false })
    }

    this.pointsVersion++
  }

  /**
   * Dispatches a reading and starts reading it back, unless one is still in flight. `Water` updates its probes' shared
   * buffers once a frame instead; called on one of them, it updates them all, as `Water` would.
   */
  update(renderer?: WebGPURenderer): void {
    if (this.disposed) return

    this.pool.update(renderer)
  }

  /** Writes its points' places on the wave plane from slot `offset`; returns how many. */
  protected writeTargets(targets: Float32Array, offset: number): number {
    const plane = scratchPlane
    const positions = this.earthCentered

    for (let index = 0; index < positions.length; index++) {
      this.surface.planePosition(positions[index]!, plane)
      targets[(offset + index) * 2] = plane.x
      targets[(offset + index) * 2 + 1] = plane.y
    }

    return positions.length
  }

  /** Turns the GPU's readings (wave height and slopes in the plane's frame) from slot `offset` into samples at each point. */
  protected read(readings: Float32Array, offset = 0): void {
    const seaLevel = this.surface.seaLevelMeters

    this.samples.forEach((sample, point) => {
      const index = offset + point
      const written = readings[index * 4 + 3]

      if (written !== 1 && written !== 2) return

      const height = readings[index * 4]!
      const normal = scratchNormal.set(-readings[index * 4 + 1]!, -readings[index * 4 + 2]!, 1).normalize()

      // From the plane's frame (at the anchor) to the point's own: a turn of at most a few tenths of a degree.
      this.surface.planeDirectionToEarth(normal)
      const { east, north, up } = this.frames[point]!

      sample.normal.set(normal.dot(east), normal.dot(north), normal.dot(up)).normalize()
      sample.waveHeightMeters = height
      sample.onWater = written === 1
      sample.heightMeters = seaLevel + height
      sample.ready = true
    })
  }

  /** Bumped by `setPoints` and `dispose`: a reading started before is dropped. */
  protected get pointsVersion(): number {
    return this.member.version
  }

  protected set pointsVersion(version: number) {
    this.member.version = version
  }

  /** The probe's compute node, shared with the other probes of its pool: for GPU timings. */
  get computeNode(): ComputeNode {
    this.computeNodeValue = this.pool.computeNode ?? this.computeNodeValue

    return this.computeNodeValue
  }

  /** Stops sampling and frees the GPU buffers. */
  dispose(): void {
    if (this.disposed) return

    this.disposed = true
    this.pointsVersion++
    this.pool.remove(this.member)
    if (this.ownsPool) this.pool.dispose()

    this.onDispose(this)
  }
}

const setFlat = (sample: WaveProbeSample, seaLevelMeters: number): void => {
  sample.heightMeters = seaLevelMeters
  sample.waveHeightMeters = 0
  sample.onWater = true
  sample.normal.set(0, 0, 1)
  sample.ready = true
}

const scratchPlane = new Vector2()
const scratchNormal = new Vector3()
