import { ClampToEdgeWrapping, FloatType, LinearFilter, Vector2, Vector4 } from 'three'
import { float, Fn, If, instancedArray, instanceIndex, ivec2, max, pow, select, sqrt, storageTexture, tanh, texture, uniform, vec2, vec4 } from 'three/tsl'
import { StorageTexture, type ComputeNode, type Node, type StorageBufferNode, type WebGPURenderer } from 'three/webgpu'

import type { WaveDepthCache } from './WaveDepthCache.js'
import type { WaveSurface } from './WaveSurface.js'
import {
  dispersionWavenumber,
  SURF_REFRACTION_COARSENING,
  SURF_REFRACTION_ITERATIONS_PER_FRAME,
  SURF_REFRACTION_UNREACHED,
  surfRefractionDirection,
  surfRefractionIterations,
  surfRefractionShallowness,
  surfRefractionUpdate,
  type SurfRefractionArithmetic,
  type SurfRefractionNeighbours,
} from './surfRefraction.js'

/** The ground the solver reads at a point of the plane: the depth the surf takes there, and whether it is water. */
export interface SurfRefractionGround {
  depthMeters: Node<'float'>
  /** 1 over water, 0 over land. */
  water: Node<'float'>
}

/** The refracted surf at a point of the plane, as the mesh reads it. */
export interface SurfRefractionSample {
  /**
   * The swell's phase there, `φ`, radians, rising along the way the waves run (the mesh's surf phase is `−φ`): the
   * plane wave `k₀ d·x` plus the solved deviation.
   */
  phase: Node<'float'>
  /** The way the waves run, unit (east, north). */
  towards: Node<'vec2'>
  /** How much of the swell reaches the point, 0 to 1: 0 behind land, where no ray arrives. */
  lit: Node<'float'>
  /** 1 where a solve covers the point, 0 where none does yet (the surf then runs at the nearest shore, as before). */
  known: Node<'float'>
}

/**
 * The surf's refraction on the GPU (`surfRefraction.ts` has the maths): the eikonal of the swell's phase over the depth
 * cache's map, coarsened by `SURF_REFRACTION_COARSENING` (192 samples a side for the mesh's default 768 texels), solved
 * after each redraw of the cache in `surfRefractionIterations` dispatches of one iteration each over every sample, in
 * place (asynchronous Jacobi: a sample may read neighbours this dispatch already updated, which only speeds it up),
 * `SURF_REFRACTION_ITERATIONS_PER_FRAME` a frame. The solve reads the depth once, at its start, into its own square, so
 * the cache may scroll or redraw meanwhile (another solve then follows); the last solve stays in use until the next is
 * done, and its phase is anchored to the plane (the plane wave `k₀ d·x` with `x` the plane's own), so crests stay put as
 * the square moves. Then the way the waves run, and two passes that carry the phase a sample onto land (extrapolated
 * along its gradient), so the filtered field holds up to the shore at the map's full resolution.
 *
 * Cost per solve on the default map: 1 + 384 + 3 dispatches over 36 864 samples (14.2 million sample iterations), over
 * 12 frames; nothing between solves. One float RGBA texture of 192² (576 KiB) holds the result.
 */
export class WaveSurfRefraction {
  /** Samples a side. */
  readonly samples: number
  /** The last solve: phase deviation from the plane wave (radians), the way the waves run (east, north), lit. */
  readonly field: StorageTexture
  /** 1 once a solve was published for the current plane. */
  readonly valid = uniform(0)
  /** The published solve's south-west corner on the plane, metres, its side, its swell's wavenumber and direction. */
  readonly corner = uniform(new Vector2())
  readonly sizeMeters = uniform(1)
  readonly deepWavenumber = uniform(0)
  readonly direction = uniform(new Vector2(1, 0))
  /** `k₀ d·corner` of the published solve, modulo a turn: the plane wave's phase at its corner. */
  readonly cornerPhase = uniform(0)
  protected readonly cache: WaveDepthCache
  protected readonly surface: WaveSurface
  protected readonly sampler
  /** The running solve's square, swell and edges. */
  protected readonly solveCorner = uniform(new Vector2())
  protected readonly solveSampleMeters = uniform(1)
  protected readonly solveDeepWavenumber = uniform(0)
  protected readonly solveDirection = uniform(new Vector2(1, 0))
  protected readonly solvePlaneStep = uniform(new Vector2())
  /** Beyond the west, east, south and north edges: the phase deviation and the lit share (`surfRefractionGhosts`). */
  protected readonly ghostPhase = uniform(new Vector4())
  protected readonly ghostLit = uniform(new Vector4())
  /** Per sample, through a solve: `k h`, shallowness, 1 over water. */
  protected readonly statics: StorageBufferNode<'vec4'>
  /** Per sample, iterated in place: phase deviation, lit. */
  protected readonly state: StorageBufferNode<'vec2'>
  /** The result before and between the passes onto land: phase deviation, way (east, north), lit. */
  protected readonly results: StorageBufferNode<'vec4'>[]
  protected readonly prepare: ComputeNode
  protected readonly iterate: ComputeNode
  /** `iterate` repeated for one frame's dispatches, one `renderer.compute` call. */
  protected readonly iterationBatch: ComputeNode[]
  protected readonly finish: ComputeNode[]
  protected readonly iterations: number
  protected iterationsLeft = 0
  protected solving = false
  /** What the running (or last) solve was started for, and what is wanted now. */
  protected solveCacheVersion = -1
  protected solveDeep = Number.NaN
  protected solveDirectionRadians = Number.NaN
  protected solveAnchorVersion = -1
  protected solveCornerX = 0
  protected solveCornerY = 0
  protected solveSize = 1
  protected publishedAnchorVersion = -1

  constructor(cache: WaveDepthCache, surface: WaveSurface, groundAt: (plane: Node<'vec2'>) => SurfRefractionGround) {
    if (cache.texels % SURF_REFRACTION_COARSENING !== 0) throw new Error(`WaveWaveSurfRefraction: the depth cache's texels (${cache.texels}) must be a multiple of ${SURF_REFRACTION_COARSENING}.`)
    this.cache = cache
    this.surface = surface
    const samples = cache.texels / SURF_REFRACTION_COARSENING
    this.samples = samples
    this.iterations = surfRefractionIterations(samples)
    const count = samples * samples
    this.field = new StorageTexture(samples, samples)
    // Full floats: the phase deviation reaches hundreds of radians, to be kept to a hundredth. Unfilterable on most
    // devices: three filters it in the shader (four loads) where the device cannot.
    this.field.type = FloatType
    this.field.minFilter = LinearFilter
    this.field.magFilter = LinearFilter
    this.field.wrapS = ClampToEdgeWrapping
    this.field.wrapT = ClampToEdgeWrapping
    this.field.generateMipmaps = false
    this.field.name = 'WaveSurfRefraction'
    this.sampler = texture(this.field)
    this.statics = instancedArray(count, 'vec4')
    this.state = instancedArray(count, 'vec2')
    this.results = [instancedArray(count, 'vec4'), instancedArray(count, 'vec4')]
    this.prepare = this.createPrepare(groundAt)
    this.iterate = this.createIterate()
    this.iterationBatch = Array.from({ length: SURF_REFRACTION_ITERATIONS_PER_FRAME }, () => this.iterate)
    this.finish = this.createFinish()
  }

  /** The sample's column and row (from the south-west), and a neighbour's index held inside the map. */
  protected indices() {
    const { samples } = this
    const index = instanceIndex.toInt()
    const column = index.mod(samples)
    const row = index.div(samples)
    return {
      index,
      column,
      row,
      west: select(column.greaterThan(0), index.sub(1), index),
      east: select(column.lessThan(samples - 1), index.add(1), index),
      south: select(row.greaterThan(0), index.sub(samples), index),
      north: select(row.lessThan(samples - 1), index.add(samples), index),
    }
  }

  /** The depth and the water read into the solve's own square, the plane wave laid as its first guess. */
  protected createPrepare(groundAt: (plane: Node<'vec2'>) => SurfRefractionGround): ComputeNode {
    const { column, row, index } = this.indices()
    return Fn(() => {
      const plane = vec2(float(column).add(0.5), float(row).add(0.5)).mul(this.solveSampleMeters).add(this.solveCorner) as unknown as Node<'vec2'>
      const ground = groundAt(plane)
      const water = ground.water.greaterThanEqual(0.5)
      const deep = this.solveDeepWavenumber as unknown as Node<'float'>
      const wavenumber = dispersionWavenumber(deep, ground.depthMeters, nodeArithmetic)
      // Land keeps the shallowest water's wavenumber, which the passes onto land extrapolate the phase with: the water
      // the map's full resolution finds inside a coarse sample of land lies at the very shore.
      const shoreWavenumber = dispersionWavenumber(deep, float(0) as unknown as Node<'float'>, nodeArithmetic)
      const shallowness = surfRefractionShallowness(deep, ground.depthMeters, nodeArithmetic)
      this.statics.element(index).assign(vec4(select(water, wavenumber, shoreWavenumber).mul(this.solveSampleMeters), shallowness, select(water, float(1), float(0)), 0))
      this.state.element(index).assign(vec2(select(water, float(0), float(SURF_REFRACTION_UNREACHED)), 0))
    })().compute(this.samples * this.samples)
  }

  /** The neighbours' phase deviations and lit shares, the ghosts beyond the edges. */
  protected neighbours(source: StorageBufferNode<'vec2'>): SurfRefractionNeighbours<Node<'float'>> {
    const { column, row, west, east, south, north } = this.indices()
    const { samples } = this
    const read = (inside: Node<'bool'>, at: Node<'int'>, ghostPhase: Node<'float'>, ghostLit: Node<'float'>) => {
      const value = source.element(at)
      return [select(inside, value.x, ghostPhase), select(inside, value.y, ghostLit)] as unknown as [Node<'float'>, Node<'float'>]
    }
    const [westPhase, westLit] = read(column.greaterThan(0) as never, west as never, this.ghostPhase.x as never, this.ghostLit.x as never)
    const [eastPhase, eastLit] = read(column.lessThan(samples - 1) as never, east as never, this.ghostPhase.y as never, this.ghostLit.y as never)
    const [southPhase, southLit] = read(row.greaterThan(0) as never, south as never, this.ghostPhase.z as never, this.ghostLit.z as never)
    const [northPhase, northLit] = read(row.lessThan(samples - 1) as never, north as never, this.ghostPhase.w as never, this.ghostLit.w as never)
    return { west: westPhase, east: eastPhase, south: southPhase, north: northPhase, westLit, eastLit, southLit, northLit }
  }

  /** One iteration over every sample over water, in place (`surfRefractionUpdate`). */
  protected createIterate(): ComputeNode {
    const { index } = this.indices()
    return Fn(() => {
      const statics = this.statics.element(index)
      If(statics.z.greaterThan(0.5), () => {
        const next = surfRefractionUpdate(
          this.neighbours(this.state),
          {
            step: statics.x as unknown as Node<'float'>,
            shallowness: statics.y as unknown as Node<'float'>,
            planeStepX: this.solvePlaneStep.x as unknown as Node<'float'>,
            planeStepY: this.solvePlaneStep.y as unknown as Node<'float'>,
            directionX: this.solveDirection.x as unknown as Node<'float'>,
            directionY: this.solveDirection.y as unknown as Node<'float'>,
          },
          nodeArithmetic,
        )
        this.state.element(index).assign(vec2(next.phase, next.lit))
      })
    })().compute(this.samples * this.samples)
  }

  /**
   * The way the waves run where the swell reaches (`surfRefractionDirection`), then two passes giving each sample of land
   * (or water no wave reaches) beside a solved one their mean, the phase extrapolated along the wave, the last into
   * `field` (what nothing reaches gets the plane wave, unlit).
   */
  protected createFinish(): ComputeNode[] {
    const { index, column, row, west, east, south, north } = this.indices()
    const { samples } = this
    const count = samples * samples
    const unreached = vec4(SURF_REFRACTION_UNREACHED, 0, 0, 0)
    const direct = Fn(() => {
      const here = this.state.element(index)
      const reached = this.statics.element(index).z.greaterThan(0.5).and(here.x.lessThan(SURF_REFRACTION_UNREACHED / 2))
      const neighbours = this.neighbours(this.state)
      const [x, y] = surfRefractionDirection(here.x as unknown as Node<'float'>, neighbours, this.solvePlaneStep.x as unknown as Node<'float'>, this.solvePlaneStep.y as unknown as Node<'float'>, nodeArithmetic)
      this.results[0]!.element(index).assign(select(reached, vec4(here.x, x, y, here.y), unreached))
    })().compute(count)
    const spread = (from: StorageBufferNode<'vec4'>, write: (value: Node<'vec4'>) => void) =>
      Fn(() => {
        const here = from.element(index)
        const sum = vec4(0).toVar()
        const found = float(0).toVar()
        const gather = (inside: Node<'bool'>, at: Node<'int'>, offsetX: number, offsetY: number) => {
          const value = from.element(at)
          If(inside.and(value.x.lessThan(SURF_REFRACTION_UNREACHED / 2)), () => {
            // The phase one sample on, along the wave: `k h` along its way, less the plane wave's own step.
            const step = this.statics.element(at).x
            const rise = value.y.mul(step).sub(this.solvePlaneStep.x).mul(offsetX).add(value.z.mul(step).sub(this.solvePlaneStep.y).mul(offsetY))
            sum.addAssign(vec4(value.x.add(rise), value.y, value.z, value.w))
            found.addAssign(1)
          })
        }
        If(here.x.lessThan(SURF_REFRACTION_UNREACHED / 2), () => {
          write(here as unknown as Node<'vec4'>)
        }).Else(() => {
          gather(column.greaterThan(0) as never, west as never, 1, 0)
          gather(column.lessThan(samples - 1) as never, east as never, -1, 0)
          gather(row.greaterThan(0) as never, south as never, 0, 1)
          gather(row.lessThan(samples - 1) as never, north as never, 0, -1)
          const mean = sum.div(max(found, 1))
          const way = mean.yz.div(max(mean.yz.length(), 1e-6))
          write(select(found.greaterThan(0), vec4(mean.x, way, mean.w), unreached) as unknown as Node<'vec4'>)
        })
      })().compute(count)
    const first = spread(this.results[0]!, value => this.results[1]!.element(index).assign(value))
    const last = spread(this.results[1]!, value => {
      const known = value.x.lessThan(SURF_REFRACTION_UNREACHED / 2)
      storageTexture(this.field, ivec2(column, row), select(known, value, vec4(0, this.solveDirection, 0))).toStack()
    })
    return [direct, first, last]
  }

  /**
   * Runs the solve's share for this frame: starts one when the cache was redrawn or the swell changed since the last
   * (once the running one is done), iterates, publishes when done. `deepWavenumber` (rad/m) and `directionRadians` (the
   * way the swell runs, from east towards north) are the surf's.
   */
  update(renderer: WebGPURenderer, deepWavenumber: number, directionRadians: number): void {
    const { cache, surface } = this
    // The plane was laid again: the last solve's coordinates mean nothing now.
    if (this.publishedAnchorVersion !== surface.anchorVersion) this.valid.value = 0
    if (this.solving && this.solveAnchorVersion !== surface.anchorVersion) this.solving = false
    const wanted = cache.version !== this.solveCacheVersion || deepWavenumber !== this.solveDeep || directionRadians !== this.solveDirectionRadians
    if (!this.solving && wanted && cache.valid.value === 1) this.start(renderer, deepWavenumber, directionRadians)
    if (!this.solving) return
    void renderer.compute(this.iterationBatch)
    this.iterationsLeft -= SURF_REFRACTION_ITERATIONS_PER_FRAME
    if (this.iterationsLeft > 0) return
    void renderer.compute(this.finish)
    this.solving = false
    this.corner.value.set(this.solveCornerX, this.solveCornerY)
    this.sizeMeters.value = this.solveSize
    this.deepWavenumber.value = this.solveDeep
    this.direction.value.copy(this.solveDirection.value)
    const cornerPhase = this.solveDeep * (this.solveDirection.value.x * this.solveCornerX + this.solveDirection.value.y * this.solveCornerY)
    this.cornerPhase.value = cornerPhase - 2 * Math.PI * Math.floor(cornerPhase / (2 * Math.PI))
    this.publishedAnchorVersion = this.solveAnchorVersion
    this.valid.value = 1
  }

  /** Starts a solve over the cache's square as it now stands: reads its depth and lays the plane wave. */
  protected start(renderer: WebGPURenderer, deepWavenumber: number, directionRadians: number): void {
    const { cache } = this
    const halfSize = cache.halfSizeMeters.value
    const sampleMeters = (2 * halfSize) / this.samples
    const directionX = Math.cos(directionRadians)
    const directionY = Math.sin(directionRadians)
    this.solveCacheVersion = cache.version
    this.solveDeep = deepWavenumber
    this.solveDirectionRadians = directionRadians
    this.solveAnchorVersion = this.surface.anchorVersion
    this.solveCornerX = cache.centre.value.x - halfSize
    this.solveCornerY = cache.centre.value.y - halfSize
    this.solveSize = 2 * halfSize
    this.solveCorner.value.set(this.solveCornerX, this.solveCornerY)
    this.solveSampleMeters.value = sampleMeters
    this.solveDeepWavenumber.value = deepWavenumber
    this.solveDirection.value.set(directionX, directionY)
    this.solvePlaneStep.value.set(deepWavenumber * sampleMeters * directionX, deepWavenumber * sampleMeters * directionY)
    // As `surfRefractionGhosts`, without its arrays: open (the swell's plane wave) beyond the edges it enters over or
    // runs along, closed beyond those it leaves by.
    const open = (entering: boolean) => (entering ? 0 : SURF_REFRACTION_UNREACHED)
    this.ghostPhase.value.set(open(directionX >= 0), open(directionX <= 0), open(directionY >= 0), open(directionY <= 0))
    this.ghostLit.value.set(directionX >= 0 ? 1 : 0, directionX <= 0 ? 1 : 0, directionY >= 0 ? 1 : 0, directionY <= 0 ? 1 : 0)
    void renderer.compute(this.prepare)
    this.iterationsLeft = this.iterations
    this.solving = true
  }

  /**
   * The refracted surf at a point of the plane, in any shader stage: the published solve's field, filtered, with the
   * plane wave added back (from the solve's corner, so the float keeps its precision).
   */
  sample(plane: Node<'vec2'>): SurfRefractionSample {
    const size = this.sizeMeters
    const local = plane.sub(this.corner)
    const inside = local.x.greaterThan(0).and(local.x.lessThan(size)).and(local.y.greaterThan(0)).and(local.y.lessThan(size))
    // Half a sample inside the edges: three's own filtering of an unfilterable texture wraps round.
    const halfSample = 0.5 / this.samples
    const uv = local.div(size).clamp(halfSample, 1 - halfSample)
    const texel = this.sampler.sample(uv).level(float(0))
    const phase = this.cornerPhase.add(local.dot(this.direction).mul(this.deepWavenumber)).add(texel.x)
    const way = texel.yz
    const length = way.length()
    return {
      phase: phase as unknown as Node<'float'>,
      towards: select(length.greaterThan(1e-4), way.div(max(length, 1e-4)), this.direction) as unknown as Node<'vec2'>,
      lit: texel.w.clamp(0, 1) as unknown as Node<'float'>,
      known: this.valid.mul(select(inside, float(1), float(0))) as unknown as Node<'float'>,
    }
  }

  /** The compute nodes of one frame's iterations, as dispatched together: for GPU timings. */
  get computeNodes(): readonly ComputeNode[] {
    return this.iterationBatch
  }

  /** True while a solve runs. */
  get busy(): boolean {
    return this.solving
  }

  dispose(): void {
    this.prepare.dispose()
    this.iterate.dispose()
    for (const kernel of this.finish) kernel.dispose()
    this.statics.value.dispose()
    this.state.value.dispose()
    for (const buffer of this.results) buffer.value.dispose()
    this.field.dispose()
  }
}

/** `SurfRefractionArithmetic` on float nodes. */
const nodeArithmetic: SurfRefractionArithmetic<Node<'float'>, Node<'bool'>> = {
  add: (value, other) => value.add(other) as unknown as Node<'float'>,
  subtract: (value, other) => value.sub(other) as unknown as Node<'float'>,
  multiply: (value, other) => value.mul(other) as unknown as Node<'float'>,
  divide: (value, other) => value.div(other) as unknown as Node<'float'>,
  minimum: (value, other) => value.min(other) as unknown as Node<'float'>,
  maximum: (value, other) => value.max(other) as unknown as Node<'float'>,
  absolute: value => value.abs() as unknown as Node<'float'>,
  squareRoot: value => sqrt(value) as unknown as Node<'float'>,
  power: (value, exponent) => pow(value, exponent) as unknown as Node<'float'>,
  // Bounded by the callers at 10, where some GPUs' tanh would overflow.
  hyperbolicTangent: value => tanh(value) as unknown as Node<'float'>,
  atLeast: (value, other) => value.greaterThanEqual(other) as unknown as Node<'bool'>,
  select: (condition, whenTrue, whenFalse) => select(condition, whenTrue, whenFalse) as unknown as Node<'float'>,
}
