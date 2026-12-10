import { ClampToEdgeWrapping, FloatType, LinearFilter, Vector2, Vector3, Vector4 } from 'three'
import {
  float,
  Fn,
  If,
  instancedArray,
  instanceIndex,
  int,
  ivec2,
  Loop,
  max,
  min,
  pow,
  select,
  smoothstep,
  sqrt,
  storageTexture,
  tanh,
  texture,
  uniform,
  vec2,
  vec4,
} from 'three/tsl'
import { StorageTexture, type ComputeNode, type Node, type StorageBufferNode, type WebGPURenderer } from 'three/webgpu'

import { ComputeCompilation } from './computeCompilation.js'
import type { WaveDepthCache } from './WaveDepthCache.js'
import type { WaveSurface } from './WaveSurface.js'
import {
  dispersionWavenumber,
  SURF_REFRACTION_COARSENING,
  SURF_REFRACTION_DEEP_SHARE,
  SURF_REFRACTION_ITERATIONS_PER_FRAME,
  SURF_REFRACTION_UNREACHED,
  surfRefractionDirection,
  surfRefractionEdgeWave,
  surfRefractionOpenEdges,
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
  /**
   * How much the refracted surf is in use at the point, 0 to 1: 1 inside the published solve's square, falling to 0 over
   * `SURF_REFRACTION_EDGE_SAMPLES` to its edge, and crossfaded over `SURF_REFRACTION_TRANSITION_SECONDS` from the solve
   * before when one is published. Above one half the refracted surf shows, below it the fallback (running at the nearest
   * shore); the surf's height dips to 0 at one half (`|2 presence − 1|`), so the two never meet with a seam and never
   * mix their unrelated phases.
   */
  presence: Node<'float'>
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
 * Beyond the edges the swell comes in over, the ghosts (`surfRefractionEdgeGhosts`, four one-thread dispatches walking
 * along the edges) carry the phase refracted along each edge, so a coast crossing one meets the swell as inside. The
 * published solve hands over to the fallback by height near its square's edge and crossfades from the one before over
 * `SURF_REFRACTION_TRANSITION_SECONDS` (`sample`'s `presence`); when the plane is laid again it moves along with it.
 *
 * Cost per solve on the default map: 1 + 4 + 384 + 3 dispatches over 36 864 samples (14.2 million sample iterations,
 * and 4 × 192 along the edges), over 12 frames; nothing between solves. One float RGBA texture of 192² (576 KiB) holds
 * the result.
 * @example
 * import { Water } from '@earthkit/water'
 *
 * const water = new Water({ preset: 'open-ocean', waves: true, waveMesh: true })
 * earth.addPlugin(water)
 *
 * // The mesh owns the solver; it runs while a swell comes in over a coast.
 * const refraction = water.waveMesh.refraction
 * const samples = refraction.samples
 */
export class WaveSurfRefraction {
  /** Samples a side. */
  readonly samples: number
  /** The last solve: phase deviation from the plane wave (radians), the way the waves run (east, north), lit. */
  readonly field: StorageTexture
  /** 1 once a solve was published (kept, moved along, when the plane is laid again). */
  readonly valid = uniform(0)
  /** The solve before the published one (its square and whether there was one), and how far the crossfade from it has gone, 0 to 1. */
  protected readonly previousCorner = uniform(new Vector2())
  protected readonly previousSizeMeters = uniform(1)
  protected readonly previousValid = uniform(0)
  protected readonly transition = uniform(1)
  protected transitionStartMilliseconds = -Infinity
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
  /** 1 for the edges the swell comes in over or runs along (west, east, south, north; `surfRefractionOpenEdges`). */
  protected readonly openEdges = uniform(new Vector4())
  /** Beyond each edge, per sample along it (west, east, south, north, `samples` each): phase deviation, lit. */
  protected readonly ghosts: StorageBufferNode<'vec2'>
  /** `surfRefractionEdgeGhosts` per edge: one thread each, along it. */
  protected readonly edgeKernels: ComputeNode[]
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
  /** Every kernel above, compiled in the background before the first solve. */
  protected readonly allKernels: readonly ComputeNode[]
  protected readonly compilation: ComputeCompilation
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
  /** The published square's centre, in ECEF and on the plane as it was laid: to move the solve along when the plane is laid again. */
  protected readonly referenceEarth = new Vector3()
  protected readonly referencePlane = new Vector2()
  /**
   * The swell's phase at the plane's anchor, radians (modulo a turn): the plane wave is `phaseOrigin + k₀ d·x`, so that
   * it stays put on the Earth when the plane is laid again elsewhere.
   */
  protected phaseOrigin = 0

  constructor(cache: WaveDepthCache, surface: WaveSurface, groundAt: (plane: Node<'vec2'>) => SurfRefractionGround) {
    if (cache.texels % SURF_REFRACTION_COARSENING !== 0) {
      throw new Error(`WaveSurfRefraction: the depth cache's texels (${cache.texels}) must be a multiple of ${SURF_REFRACTION_COARSENING}.`)
    }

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
    this.ghosts = instancedArray(4 * samples, 'vec2')
    this.prepare = this.createPrepare(groundAt)
    this.edgeKernels = [0, 1, 2, 3].map(side => this.createEdgeKernel(side))
    this.iterate = this.createIterate()
    this.iterationBatch = Array.from({ length: SURF_REFRACTION_ITERATIONS_PER_FRAME }, () => this.iterate)
    this.finish = this.createFinish()
    this.allKernels = [this.prepare, ...this.edgeKernels, this.iterate, ...this.finish]
    this.compilation = new ComputeCompilation(surface.compilationHooks)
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

      this.statics
        .element(index)
        .assign(vec4(select(water, wavenumber, shoreWavenumber).mul(this.solveSampleMeters), shallowness, select(water, float(1), float(0)), 0))
      this.state.element(index).assign(vec2(select(water, float(0), float(SURF_REFRACTION_UNREACHED)), 0))
    })().compute(this.samples * this.samples)
  }

  /** The neighbours' phase deviations and lit shares, the ghosts beyond the edges. */
  protected neighbours(source: StorageBufferNode<'vec2'>): SurfRefractionNeighbours<Node<'float'>> {
    const { column, row, west, east, south, north } = this.indices()
    const { samples } = this
    const read = (inside: Node<'bool'>, at: Node<'int'>, ghost: Node<'int'>) => {
      const value = select(inside, source.element(at), this.ghosts.element(ghost))

      return [value.x, value.y] as unknown as [Node<'float'>, Node<'float'>]
    }
    const [westPhase, westLit] = read(column.greaterThan(0) as never, west as never, row as never)
    const [eastPhase, eastLit] = read(column.lessThan(samples - 1) as never, east as never, row.add(samples) as never)
    const [southPhase, southLit] = read(row.greaterThan(0) as never, south as never, column.add(2 * samples) as never)
    const [northPhase, northLit] = read(row.lessThan(samples - 1) as never, north as never, column.add(3 * samples) as never)

    return { west: westPhase, east: eastPhase, south: southPhase, north: northPhase, westLit, eastLit, southLit, northLit }
  }

  /**
   * The ghosts beyond one edge (0 west, 1 east, 2 south, 3 north): `surfRefractionEdgeGhosts` on the GPU, one thread
   * walking along the edge from where the swell comes along it. Closed edges get nothing (unreached, unlit).
   */
  protected createEdgeKernel(side: number): ComputeNode {
    const { samples } = this
    const last = samples - 1
    const sampleAt = (along: Node<'int'>) =>
      (side === 0 ? along.mul(samples) : side === 1 ? along.mul(samples).add(last) : side === 2 ? along : along.add(last * samples)) as unknown as Node<'int'>
    const inwardOffset = [1, -1, samples, -samples][side]!
    const alongOffset = side < 2 ? samples : 1
    const planeStepAlong = (side < 2 ? this.solvePlaneStep.y : this.solvePlaneStep.x) as unknown as Node<'float'>
    const planeStepInward = [this.solvePlaneStep.x, this.solvePlaneStep.x.negate(), this.solvePlaneStep.y, this.solvePlaneStep.y.negate()][
      side
    ] as unknown as Node<'float'>
    const open = [this.openEdges.x, this.openEdges.y, this.openEdges.z, this.openEdges.w][side]!
    const unreached = vec2(SURF_REFRACTION_UNREACHED, 0)

    return Fn(() => {
      const forward = planeStepAlong.greaterThanEqual(0)
      const line = float(0).toVar()
      const blocked = float(0).toVar()
      const first = float(1).toVar()
      const deepStep = this.solveDeepWavenumber.mul(this.solveSampleMeters).mul(1 + SURF_REFRACTION_DEEP_SHARE)

      Loop(samples, ({ i }: { i: Node<'int'> }) => {
        const along = select(forward, i, int(last).sub(i)) as unknown as Node<'int'>
        const at = sampleAt(along)
        const ghost = this.ghosts.element(along.add(side * samples))
        const here = this.statics.element(at)

        If(open.lessThan(0.5), () => {
          ghost.assign(unreached)
        })
          .ElseIf(here.z.lessThan(0.5), () => {
            ghost.assign(unreached)
            blocked.assign(1)
          })
          .Else(() => {
            const step = here.x
            const neighbourStep = (inside: Node<'bool'>, index: Node<'int'>) => {
              const neighbour = this.statics.element(select(inside, index, at))

              return select(inside.and(neighbour.z.greaterThan(0.5)), neighbour.x, step)
            }
            const before = neighbourStep(along.greaterThan(0) as never, at.sub(alongOffset) as never)
            const after = neighbourStep(along.lessThan(last) as never, at.add(alongOffset) as never)
            const inner = neighbourStep(float(1).greaterThan(0) as never, at.add(inwardOffset) as never)
            const wave = surfRefractionEdgeWave(
              step as unknown as Node<'float'>,
              after.sub(before).mul(0.5) as unknown as Node<'float'>,
              inner.sub(step) as unknown as Node<'float'>,
              planeStepAlong,
              planeStepInward,
              nodeArithmetic,
            )

            If(step.lessThanEqual(deepStep), () => {
              line.assign(0)
              blocked.assign(0)
            }).ElseIf(first.lessThan(0.5), () => {
              line.addAssign(select(forward, float(1), float(-1)).mul(wave.along.sub(planeStepAlong)))
            })
            first.assign(0)
            ghost.assign(select(blocked.greaterThan(0.5), unreached, vec2(line.sub(wave.inward.sub(planeStepInward)), 1)))
          })
      })
    })().compute(1)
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
      const reached = this.statics
        .element(index)
        .z.greaterThan(0.5)
        .and(here.x.lessThan(SURF_REFRACTION_UNREACHED / 2))
      const neighbours = this.neighbours(this.state)
      const [x, y] = surfRefractionDirection(
        here.x as unknown as Node<'float'>,
        neighbours,
        this.solvePlaneStep.x as unknown as Node<'float'>,
        this.solvePlaneStep.y as unknown as Node<'float'>,
        nodeArithmetic,
      )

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
    const now = performance.now()

    this.transition.value = Math.min(Math.max((now - this.transitionStartMilliseconds) / (SURF_REFRACTION_TRANSITION_SECONDS * 1000), 0), 1)
    // The plane was laid again: the published solve moves with it, and a running one starts over.
    if (this.publishedAnchorVersion !== surface.anchorVersion) this.reproject()

    if (this.solving && this.solveAnchorVersion !== surface.anchorVersion) this.solving = false

    // No solve until the kernels compiled in the background: the surf runs straight in from offshore meanwhile.
    if (!this.compilation.ready(renderer, this.allKernels)) return

    const wanted = cache.version !== this.solveCacheVersion || deepWavenumber !== this.solveDeep || directionRadians !== this.solveDirectionRadians

    if (!this.solving && wanted && cache.valid.value === 1) this.start(renderer, deepWavenumber, directionRadians)

    if (!this.solving) return

    void renderer.compute(this.iterationBatch)
    this.iterationsLeft -= SURF_REFRACTION_ITERATIONS_PER_FRAME
    if (this.iterationsLeft > 0) return

    void renderer.compute(this.finish)
    this.solving = false
    this.publish(now)
  }

  /** Publishes the solve just finished, crossfading from the one before. */
  protected publish(now: number): void {
    this.previousCorner.value.copy(this.corner.value)
    this.previousSizeMeters.value = this.sizeMeters.value
    this.previousValid.value = this.valid.value
    this.transitionStartMilliseconds = now
    this.transition.value = 0
    this.corner.value.set(this.solveCornerX, this.solveCornerY)
    this.sizeMeters.value = this.solveSize
    this.deepWavenumber.value = this.solveDeep
    this.direction.value.copy(this.solveDirection.value)
    const cornerPhase = this.phaseOrigin + this.solveDeep * (this.solveDirection.value.x * this.solveCornerX + this.solveDirection.value.y * this.solveCornerY)

    this.cornerPhase.value = cornerPhase - 2 * Math.PI * Math.floor(cornerPhase / (2 * Math.PI))
    this.publishedAnchorVersion = this.solveAnchorVersion
    this.valid.value = 1
    // Where its centre lies on the Earth, to follow it when the plane is laid again.
    this.referencePlane.set(this.solveCornerX + this.solveSize / 2, this.solveCornerY + this.solveSize / 2)
    this.planeToEarth(this.referencePlane, this.referenceEarth)
  }

  /**
   * Moves the published solve onto the plane as laid again (it shifts by whole kilometres, and turns by a fraction of a
   * degree, which is left out: a few metres at the square's edge), and the plane wave's origin with it, so the crests stay
   * put. Without a plane to follow, the solve is dropped.
   */
  protected reproject(): void {
    const { surface } = this

    this.publishedAnchorVersion = surface.anchorVersion
    if (this.valid.value === 0) return

    if (surface.planePosition(this.referenceEarth, scratchPlane) === null) {
      this.valid.value = 0
      this.previousValid.value = 0

      return
    }

    const shiftX = scratchPlane.x - this.referencePlane.x
    const shiftY = scratchPlane.y - this.referencePlane.y

    this.corner.value.x += shiftX
    this.corner.value.y += shiftY
    this.previousCorner.value.x += shiftX
    this.previousCorner.value.y += shiftY
    this.referencePlane.copy(scratchPlane)
    // The plane wave k₀ d·x keeps its phase on the Earth: x grew by the shift.
    const origin = this.phaseOrigin - this.deepWavenumber.value * (this.direction.value.x * shiftX + this.direction.value.y * shiftY)

    this.phaseOrigin = origin - 2 * Math.PI * Math.floor(origin / (2 * Math.PI))
  }

  /** A point of the plane in ECEF, into `target` (the plane's origin when it is not laid yet). */
  protected planeToEarth(plane: Vector2, target: Vector3): Vector3 {
    const { surface } = this

    if (surface.planeOrigin(target) === null) return target.set(0, 0, 0)

    target.addScaledVector(surface.planeDirectionToEarth(scratchEast.set(1, 0, 0)), plane.x)

    return target.addScaledVector(surface.planeDirectionToEarth(scratchNorth.set(0, 1, 0)), plane.y)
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
    const [west, east, south, north] = surfRefractionOpenEdges(directionX, directionY)

    this.openEdges.value.set(west ? 1 : 0, east ? 1 : 0, south ? 1 : 0, north ? 1 : 0)
    void renderer.compute(this.prepare)
    void renderer.compute(this.edgeKernels)
    this.iterationsLeft = this.iterations
    this.solving = true
  }

  /**
   * The refracted surf at a point of the plane, in any shader stage: the published solve's field, filtered, with the
   * plane wave added back (from the solve's corner, so the float keeps its precision).
   */
  sample(plane: Node<'vec2'>): SurfRefractionSample {
    const size = this.sizeMeters
    const local = plane.sub(this.corner) as unknown as Node<'vec2'>
    // Half a sample inside the edges: three's own filtering of an unfilterable texture wraps round.
    const halfSample = 0.5 / this.samples
    const uv = local.div(size).clamp(halfSample, 1 - halfSample)
    const texel = this.sampler.sample(uv).level(float(0))
    const phase = this.cornerPhase.add(local.dot(this.direction).mul(this.deepWavenumber)).add(texel.x)
    const way = texel.yz
    const length = way.length()
    const current = this.valid.mul(this.edgeFade(local, size))
    const previous = this.previousValid.mul(this.edgeFade(plane.sub(this.previousCorner), this.previousSizeMeters))

    return {
      phase: phase as unknown as Node<'float'>,
      towards: select(length.greaterThan(1e-4), way.div(max(length, 1e-4)), this.direction) as unknown as Node<'vec2'>,
      lit: texel.w.clamp(0, 1) as unknown as Node<'float'>,
      presence: previous.add(current.sub(previous).mul(this.transition)) as unknown as Node<'float'>,
    }
  }

  /** 1 inside a square (`local` from its south-west corner, `size` its side), falling to 0 over `SURF_REFRACTION_EDGE_SAMPLES` to its edge. */
  protected edgeFade(local: Node<'vec2'>, size: Node<'float'>): Node<'float'> {
    const inside = min(min(local.x, local.y), min(size.sub(local.x), size.sub(local.y)))

    return smoothstep(0, size.mul(SURF_REFRACTION_EDGE_SAMPLES / this.samples), inside) as unknown as Node<'float'>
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
    this.compilation.afterCompile(() => this.disposeResources())
  }

  protected disposeResources(): void {
    this.prepare.dispose()
    for (const kernel of this.edgeKernels) kernel.dispose()

    this.ghosts.value.dispose()
    this.iterate.dispose()
    for (const kernel of this.finish) kernel.dispose()

    this.statics.value.dispose()
    this.state.value.dispose()
    for (const buffer of this.results) buffer.value.dispose()

    this.field.dispose()
  }
}

/** Samples over which the refracted surf gives way to the fallback before the solved square's edge. */
export const SURF_REFRACTION_EDGE_SAMPLES = 12
/** How long a newly published solve takes to take over from the one before (or from the fallback), seconds. */
export const SURF_REFRACTION_TRANSITION_SECONDS = 1.5

const scratchPlane = new Vector2()
const scratchEast = new Vector3()
const scratchNorth = new Vector3()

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
