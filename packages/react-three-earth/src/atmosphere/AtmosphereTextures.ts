// Generation and caching of the Bruneton lookup textures; the passes are in precomputePasses.ts, the targets in
// atmosphereTextureTargets.ts.

import { FloatType, HalfFloatType, LinearFilter, NearestFilter, type RenderTarget, type RenderTarget3D, type Texture, type TextureDataType } from 'three'
import { uniform } from 'three/tsl'
import { NodeMaterial, QuadMesh, type Node, type Renderer } from 'three/webgpu'

import type { AtmosphereModel, AtmosphereTextureSet } from './AtmosphereModel.js'
import { createAtmosphereCacheKey, type AtmosphereTextureCache, type AtmosphereTextureData } from './AtmosphereTextureCache.js'
import { fitsTargets, isPlausible, readLookupTargets } from './atmosphereTextureChecks.js'
import {
  createCopyUnits,
  createPassUnits,
  createScatteringSource,
  createDataSource,
  createPreciseTarget,
  createScatteringTarget,
  makeAdditive,
  TransientTargets,
  type CopyPassContext,
  type MaterialFactory,
  type WorkUnit,
} from './atmosphereTextureTargets.js'
import { GenerationPacer } from './GenerationPacer.js'
import { createGpuIdleWaiter, nextFrame, nextTask, type GpuIdleWaiter } from './GpuIdleWaiter.js'
import { createPrecomputeUnits } from './precomputePasses.js'

export { isPlausible } from './atmosphereTextureChecks.js'

/** Thrown inside `generate` when its signal aborts; `generate` turns it into a `null` result. */
class GenerationAborted extends Error {}

const throwIfAborted = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted === true) throw new GenerationAborted()
}

/** A paced generation in progress (`AtmosphereTextures.runPaced`). */
export interface PacedRun {
  renderer: Renderer
  units: WorkUnit[]
  weights: number[]
  pacer: GenerationPacer
  /** Null once the GPU failed to answer a wait: untimed batches from then on. */
  timer: GpuIdleWaiter | null
  latencyMilliseconds: number
  compiled: Set<NodeMaterial>
  next: number
  signal: AbortSignal | undefined
}

/**
 * Feeds a timed batch to the pacer. On a fast GPU a batch can finish within the waiter's latency: the whole wait, an upper
 * bound of its GPU time, then only seeds or lowers the estimate, so batches keep growing. Details: docs/spike/SPIKE.md, "Generation pacing".
 */
const observeBatch = (run: PacedRun, batch: WorkUnit[], waitedMilliseconds: number): void => {
  const { pacer } = run
  const weight = batch.reduce((sum, unit) => sum + unit.weight, 0)
  const gpuMilliseconds = waitedMilliseconds - run.latencyMilliseconds
  const estimate = pacer.millisecondsPerWeight

  if (gpuMilliseconds > 0) pacer.observe(weight, gpuMilliseconds)
  else if (estimate === null || waitedMilliseconds / weight < estimate) pacer.observe(weight, waitedMilliseconds)
}

/** What `AtmosphereTextures.prepareUnits` loads or generates from. */
export interface UnitRequest {
  cache: AtmosphereTextureCache | null
  cacheKey: string | null
  scatteringType: TextureDataType
  createMaterial: MaterialFactory
  disposables: { dispose(): void }[]
  precomputed: (() => Promise<AtmosphereTextureData | null>) | null
  signal: AbortSignal | undefined
}

/** The units that fill the textures, and where their data came from. */
export interface PreparedUnits {
  units: WorkUnit[]
  loadedFromCache: boolean
  /** The precomputed file's data when it was uploaded, else null. */
  precomputed: AtmosphereTextureData | null
}

/** What `AtmosphereTextures.storeAfterGenerating` stores, and where. */
export interface StoreRequest {
  cache: AtmosphereTextureCache | null
  cacheKey: string | null
  source: PreparedUnits
  signal: AbortSignal | undefined
}

/**
 * Options of `AtmosphereTextures.generate`.
 *
 * @example
 * ```ts
 * import { AtmosphereTextureCache, type AtmosphereTexturesGenerateOptions } from '@earthkit/globe/atmosphere'
 *
 * const options: AtmosphereTexturesGenerateOptions = { cache: new AtmosphereTextureCache(), precomputed: null }
 * ```
 */
export interface AtmosphereTexturesGenerateOptions {
  /** Loads the textures from this cache when it holds them, and stores them in it otherwise. */
  cache?: AtmosphereTextureCache | null
  /**
   * Loads textures made earlier for these parameters (`decodeAtmosphereTextures`), called only when the cache does not
   * hold them: uploaded instead of generated, then stored in the cache. Null, or textures of other sizes, generate as usual.
   */
  precomputed?: (() => Promise<AtmosphereTextureData | null>) | null
}

/**
 * The precomputed lookup textures of the Bruneton model: transmittance, scattering (4D packed into 3D) and
 * ground irradiance. `generate` fills them once, on the GPU, with fragment passes only (3D textures are
 * rendered slice by slice), so the WebGL 2 backend works too.
 *
 * @example
 * ```ts
 * import { AtmosphereModel, AtmosphereParameters, AtmosphereTextureCache, AtmosphereTextures } from '@earthkit/globe/atmosphere'
 * import type { WebGPURenderer } from 'three/webgpu'
 *
 * declare const renderer: WebGPURenderer
 *
 * const textures = new AtmosphereTextures(new AtmosphereModel(AtmosphereParameters.create()))
 * // Fills the lookups on the GPU over several frames; a cache makes the next visit skip it.
 * await textures.generate(renderer, undefined, { cache: new AtmosphereTextureCache() })
 * textures.dispose()
 * ```
 */
export class AtmosphereTextures implements AtmosphereTextureSet {
  readonly model: AtmosphereModel

  protected readonly transmittanceTarget: RenderTarget
  protected readonly scatteringTarget: RenderTarget3D
  protected readonly irradianceTarget: RenderTarget

  /**
   * GPU time spent on generation per animation frame, in milliseconds: each frame's batch of passes is sized from the
   * measured cost of the previous ones, so the app keeps its frame rate while the textures fill (a single slice is never
   * split). Raise it for a faster startup when the app has headroom, lower it if frames still drop. Infinity generates
   * everything in one frame, for a loading screen. Textures from the cache or a precomputed file ignore it: their upload
   * takes one frame (about 30 ms on an integrated GPU).
   */
  budgetMillisecondsPerFrame = 4

  /**
   * Once the measured cost says that everything left takes less GPU time than this, it all runs in the
   * next frame: one slightly long frame instead of hundreds of paced ones. On a desktop or laptop GPU the
   * whole generation costs a few tens of milliseconds, so it finishes within a few frames; on a phone,
   * where it costs seconds, generation stays paced. 0 always paces.
   */
  maximumStallMilliseconds = 50

  /**
   * Units (passes, or slices of 3D passes) per frame where the GPU's work cannot be timed (neither a
   * WebGPU nor a WebGL 2 backend, or a GPU that stopped answering). Unused otherwise.
   */
  untimedUnitsPerFrame = 8

  /** Longest wait for the GPU to report a batch done before carrying on regardless, in milliseconds. */
  maximumGpuWaitMilliseconds = 1000

  /** Wall time of the last generation (or cache load), from the first pass to the GPU finishing, in milliseconds. */
  generationTimeMilliseconds: number | null = null

  /** Animation frames the last generation (or cache load) took. */
  generationFrames: number | null = null

  /** Whether the current textures were loaded from the cache rather than generated. */
  loadedFromCache = false

  /** The last `generate`'s write to the cache, still reading the textures back, or null: keep them until it settles. */
  storing: Promise<void> | null = null

  /** Whether the current textures were uploaded from precomputed ones (`AtmosphereTexturesGenerateOptions.precomputed`). */
  loadedFromPrecomputed = false

  /** The material the quad holds until a pass sets its own; the passes' materials are disposed with their units. */
  protected readonly placeholderMaterial = new NodeMaterial()
  protected readonly quad = new QuadMesh(this.placeholderMaterial)
  protected readonly slice = uniform(0)

  constructor(model: AtmosphereModel) {
    this.model = model
    const sizes = model.parameters.textureSizesTexels
    const scatteringSize = model.parameters.getScatteringTextureSizeTexels()

    this.transmittanceTarget = createPreciseTarget('atmosphereTransmittance', sizes.transmittance.x, sizes.transmittance.y, false)
    this.scatteringTarget = createScatteringTarget(['atmosphereScattering'], scatteringSize)
    this.irradianceTarget = createPreciseTarget('atmosphereIrradiance', sizes.irradiance.x, sizes.irradiance.y, false)
    this.quad.name = 'AtmosphereTextures'
  }

  /** Matches the 32-bit textures' filters to how the model reads them. Call before their first use. */
  setHardwareFiltering(enabled: boolean): void {
    const filter = enabled ? LinearFilter : NearestFilter

    for (const target of [this.transmittanceTarget, this.irradianceTarget]) {
      target.texture.minFilter = filter
      target.texture.magFilter = filter
    }
  }

  get transmittance(): Texture {
    return this.transmittanceTarget.texture
  }

  get scattering(): Texture {
    return this.scatteringTarget.texture
  }

  get irradiance(): Texture {
    return this.irradianceTarget.texture
  }

  /**
   * The scattering texture is filtered in hardware and accumulates orders by additive blending: 32-bit
   * floats where the GPU can filter and blend them, half floats otherwise (enough for radiance).
   */
  protected selectScatteringType(renderer: Renderer): TextureDataType {
    return renderer.hasFeature('float32-filterable') && renderer.hasFeature('float32-blendable') ? FloatType : HalfFloatType
  }

  /**
   * Fills every lookup texture, a batch of passes per animation frame within `budgetMillisecondsPerFrame`
   * so the app keeps drawing, or loads them from `options.cache` when it holds them for these parameters
   * (and stores them there after generating). The renderer must be initialised. Resolves once the GPU has
   * finished, with the time taken in milliseconds, or with null if `signal` aborted first (nothing is
   * rendered after that). Temporary resources are released in every case; storing in the cache continues
   * in the background.
   */
  async generate(renderer: Renderer, signal?: AbortSignal, options: AtmosphereTexturesGenerateOptions = {}): Promise<number | null> {
    const start = performance.now()

    this.storing = null
    const scatteringType = this.selectScatteringType(renderer)

    this.scatteringTarget.texture.type = scatteringType
    const cache = options.cache ?? null
    const cacheKey = cache === null ? null : createAtmosphereCacheKey(this.model.parameters, scatteringType === HalfFloatType)
    const materials: NodeMaterial[] = []
    const createMaterial: MaterialFactory = (fragment, additive = false) => {
      const material = new NodeMaterial()

      material.name = 'AtmosphereTexturesPass'
      material.fragmentNode = fragment
      material.depthTest = false
      material.depthWrite = false
      materials.push(material)

      return additive ? makeAdditive(material) : material
    }
    const disposables: { dispose(): void }[] = []
    let source: PreparedUnits

    try {
      source = await this.prepareUnits({ cache, cacheKey, scatteringType, createMaterial, disposables, precomputed: options.precomputed ?? null, signal })
      // Uploaded textures (from the cache or a file) are a few copies: no GPU work worth pacing.
      const uploading = source.loadedFromCache || source.precomputed !== null

      this.generationFrames = uploading ? await this.runInOneFrame(renderer, source.units, signal) : await this.runPaced(renderer, source.units, signal)
      // Reading one texel back waits for every pass to finish on the GPU.
      await renderer.readRenderTargetPixelsAsync(this.irradianceTarget, 0, 0, 1, 1)
      throwIfAborted(signal)
    } catch (error) {
      // A readback interrupted by disposal is a cancellation too, not a failure.
      if (error instanceof GenerationAborted || signal?.aborted === true) return null

      throw error
    } finally {
      for (const material of materials) material.dispose()

      for (const disposable of disposables) disposable.dispose()
    }

    this.loadedFromCache = source.loadedFromCache
    this.loadedFromPrecomputed = source.precomputed !== null
    this.generationTimeMilliseconds = performance.now() - start
    this.storing = this.storeAfterGenerating(renderer, { cache, cacheKey, source, signal })

    return this.generationTimeMilliseconds
  }

  /** The units that fill the textures: from the cache first, then the precomputed file, then generation. */
  protected async prepareUnits(request: UnitRequest): Promise<PreparedUnits> {
    const { cache, cacheKey, scatteringType, createMaterial, disposables, signal } = request
    let cached = cache === null || cacheKey === null ? null : await cache.read(cacheKey)

    if (cached === null && cache !== null && scatteringType !== HalfFloatType) {
      cached = await cache.read(createAtmosphereCacheKey(this.model.parameters, true))
    }

    throwIfAborted(signal)
    const fromCache = cached === null ? null : this.createUploadUnits(cached, scatteringType, createMaterial, disposables)

    if (fromCache !== null) return { units: fromCache, loadedFromCache: true, precomputed: null }

    const fromFile = await this.preparePrecomputedUnits(request)

    if (fromFile !== null) return fromFile

    const transient = new TransientTargets(this.model, scatteringType, this.model.hardwareFiltering)

    disposables.push(transient)

    return { units: this.createUnits(transient, createMaterial), loadedFromCache: false, precomputed: null }
  }

  /** Upload units for the precomputed file, or null without one or when it holds other sizes. */
  protected async preparePrecomputedUnits(request: UnitRequest): Promise<PreparedUnits | null> {
    if (request.precomputed === null) return null

    const precomputed = await request.precomputed()

    throwIfAborted(request.signal)
    if (precomputed === null) return null

    const units = this.createUploadUnits(precomputed, request.scatteringType, request.createMaterial, request.disposables)

    if (units !== null) return { units, loadedFromCache: false, precomputed }

    console.warn('Atmosphere: the precomputed textures have other sizes than these parameters; generating them instead.')

    return null
  }

  /** Stores what was generated or uploaded in the cache (in the background), or returns null when nothing is stored. */
  protected storeAfterGenerating(renderer: Renderer, { cache, cacheKey, source, signal }: StoreRequest): Promise<void> | null {
    if (cache === null) return null

    if (source.precomputed !== null) {
      // Stored as given (half floats), so later visits skip the download; no readback needed.
      return cache
        .write(createAtmosphereCacheKey(this.model.parameters, true), source.precomputed)
        .catch((error: unknown) => console.warn('Atmosphere: could not cache the lookup textures.', error))
    }

    return cacheKey !== null && !source.loadedFromCache ? this.store(renderer, cache, cacheKey, signal) : null
  }

  /**
   * Runs the units in order, one batch per animation frame. Each batch starts once the GPU has caught up
   * with the app's frame and is timed until the GPU finishes it, which is what sizes the next one.
   * Returns the number of frames used.
   */
  protected async runPaced(renderer: Renderer, units: WorkUnit[], signal?: AbortSignal): Promise<number> {
    const waiter = createGpuIdleWaiter(renderer)
    // Becomes null (untimed batches from then on) if the GPU ever fails to answer a wait.
    const timer = this.budgetMillisecondsPerFrame === Infinity ? null : waiter
    const latencyMilliseconds = timer === null ? 0 : await this.measureWaiterLatency(timer, signal)
    const run: PacedRun = {
      renderer,
      units,
      weights: units.map(unit => unit.weight),
      pacer: new GenerationPacer(this.budgetMillisecondsPerFrame),
      timer: latencyMilliseconds === null ? null : timer,
      latencyMilliseconds: latencyMilliseconds ?? 0,
      // A material's first draw compiles its shader, which says nothing about the GPU cost of later draws.
      compiled: new Set<NodeMaterial>(),
      next: 0,
      signal,
    }
    let frames = 0

    while (run.next < units.length) {
      await nextFrame()
      throwIfAborted(signal)
      frames++
      if (run.timer === null) this.runUntimedBatch(run)
      else await this.runTimedBatch(run, run.timer)
    }

    return frames
  }

  /**
   * The waiter's own latency (a promise or a poll), which is not GPU work: the fastest of a few waits with nothing of ours
   * queued (the app may slip a frame into one of them). Null if the GPU failed to answer.
   */
  protected async measureWaiterLatency(timer: GpuIdleWaiter, signal: AbortSignal | undefined): Promise<number | null> {
    let answered = await this.waitForGpu(timer, signal)
    let latencyMilliseconds = Infinity

    for (let sample = 0; sample < 3 && answered; sample++) {
      const before = performance.now()

      answered = await this.waitForGpu(timer, signal)
      latencyMilliseconds = Math.min(latencyMilliseconds, performance.now() - before)
    }

    return answered ? latencyMilliseconds : null
  }

  /** Runs `untimedUnitsPerFrame` units where the GPU cannot be timed. */
  protected runUntimedBatch(run: PacedRun): void {
    const perFrame = this.budgetMillisecondsPerFrame === Infinity ? Infinity : Math.max(1, Math.floor(this.untimedUnitsPerFrame))
    const count = Math.min(run.units.length - run.next, perFrame)

    this.runUnits(run.renderer, run.units.slice(run.next, run.next + count))
    run.next += count
  }

  /** Runs one batch sized by the pacer, timed until the GPU finishes it, which sizes the next one. */
  protected async runTimedBatch(run: PacedRun, timer: GpuIdleWaiter): Promise<void> {
    const { units, compiled, signal } = run

    // Let the app's own animation-frame callbacks submit this frame first, then wait for the GPU to
    // finish it: otherwise the app's frame would queue ahead of the batch and be timed as part of it.
    await nextTask()
    if (!(await this.waitForGpu(timer, signal))) run.timer = null

    const count = this.timedBatchCount(run)
    const batch = units.slice(run.next, run.next + count)
    const compiling = batch.some(unit => !compiled.has(unit.material))

    for (const unit of batch) compiled.add(unit.material)

    const before = performance.now()

    this.runUnits(run.renderer, batch)
    if (run.timer !== null) {
      if (!(await this.waitForGpu(timer, signal))) run.timer = null
      else if (!compiling) observeBatch(run, batch, performance.now() - before)
    }

    run.next += count
  }

  /** How many units the next timed batch runs: all that remain once they fit `maximumStallMilliseconds`, else the pacer's plan. */
  protected timedBatchCount(run: PacedRun): number {
    const { units, weights, pacer, compiled, next } = run
    // Only once every remaining shader has compiled: a first draw compiles synchronously, and the estimate
    // covers GPU time only.
    const finish =
      run.timer !== null &&
      pacer.estimateRemaining(weights, next) <= this.maximumStallMilliseconds &&
      units.slice(next).every(unit => compiled.has(unit.material))

    if (finish) return units.length - next

    return run.timer === null ? 1 : pacer.plan(weights, next)
  }

  /**
   * Runs every unit in the next animation frame, untimed: for uploads (the cache, a precomputed file), three copy passes
   * and their uploads, about 30 ms on an integrated GPU. Pacing them cost several frames of waiting on the GPU for no
   * gain (the latency samples alone took over 100 ms). Returns 1, the frames used.
   */
  protected async runInOneFrame(renderer: Renderer, units: WorkUnit[], signal?: AbortSignal): Promise<number> {
    await nextFrame()
    throwIfAborted(signal)
    this.runUnits(renderer, units)

    return 1
  }

  /**
   * Waits for the GPU, giving up when `signal` aborts (a lost device may never answer) or after
   * `maximumGpuWaitMilliseconds`. Returns false if it gave up on time: the GPU cannot be timed.
   */
  protected async waitForGpu(waiter: GpuIdleWaiter, signal?: AbortSignal): Promise<boolean> {
    throwIfAborted(signal)
    let timeout: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    let answered = false

    try {
      await Promise.race([
        waiter.wait().then(() => {
          answered = true
        }),
        new Promise<void>(resolve => {
          timeout = setTimeout(resolve, this.maximumGpuWaitMilliseconds)
        }),
        new Promise<void>(resolve => {
          onAbort = resolve
          signal?.addEventListener('abort', onAbort, { once: true })
        }),
      ])
    } finally {
      clearTimeout(timeout)
      if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort)
    }

    throwIfAborted(signal)

    return answered
  }

  /** Draws the units without disturbing the app's renderer state. */
  protected runUnits(renderer: Renderer, units: WorkUnit[]): void {
    const previousTarget = renderer.getRenderTarget()
    const previousCubeFace = renderer.getActiveCubeFace()
    const previousMipmapLevel = renderer.getActiveMipmapLevel()
    // Accumulating passes blend onto what the target holds: the renderer must not clear it first.
    const previousAutoClear = renderer.autoClear

    renderer.autoClear = false
    try {
      for (const unit of units) {
        this.quad.material = unit.material
        const slices = typeof unit.slices === 'number' ? Array.from({ length: unit.slices }, (_value, slice) => slice) : unit.slices

        for (const slice of slices) {
          this.slice.value = slice
          renderer.setRenderTarget(unit.target, slice)
          this.quad.render(renderer)
        }
      }
    } finally {
      renderer.autoClear = previousAutoClear
      renderer.setRenderTarget(previousTarget, previousCubeFace, previousMipmapLevel)
    }
  }

  /** The pass sequence of Bruneton's Model::Precompute, as frame-sized units. */
  protected createUnits(transient: TransientTargets, createMaterial: MaterialFactory): WorkUnit[] {
    return createPrecomputeUnits({
      model: this.model,
      slice: this.slice,
      transmittanceTarget: this.transmittanceTarget,
      irradianceTarget: this.irradianceTarget,
      scatteringTarget: this.scatteringTarget,
      transient,
      createMaterial,
      passUnits: (target, material, costPerTexel) => this.passUnits(target, material, costPerTexel),
    })
  }

  /**
   * Units drawing a full-screen pass into a 2D target, or into the slices of a 3D one: one unit per slice
   * for costly passes, one for all slices of a cheap one (a copy), so that cheap passes never cost a frame
   * per slice.
   */
  protected passUnits(target: RenderTarget, material: NodeMaterial, costPerTexel: number): WorkUnit[] {
    return createPassUnits(target, material, costPerTexel)
  }

  /**
   * Units copying cached texture data into the lookup textures, or null if the data does not match their
   * sizes or storage type. The data textures are added to `disposables`.
   */
  protected createUploadUnits(
    data: AtmosphereTextureData,
    scatteringType: TextureDataType,
    createMaterial: MaterialFactory,
    disposables: { dispose(): void }[],
  ): WorkUnit[] | null {
    const transmittanceTarget = this.transmittanceTarget
    const irradianceTarget = this.irradianceTarget
    const scatteringTarget = this.scatteringTarget

    if (!fitsTargets(data, { transmittance: transmittanceTarget, irradiance: irradianceTarget, scattering: scatteringTarget })) return null

    const sources = {
      transmittance: createDataSource(data.transmittance, transmittanceTarget),
      irradiance: createDataSource(data.irradiance, irradianceTarget),
      scattering: createScatteringSource(data, scatteringTarget),
    }

    disposables.push(sources.transmittance, sources.irradiance, sources.scattering)

    return createCopyUnits(
      this.copyPassContext(fragment => createMaterial(fragment)),
      sources,
    )
  }

  /** What the copy passes (uploads, `copyFrom`) draw into, with their materials. */
  protected copyPassContext(createMaterial: (fragment: Node) => NodeMaterial): CopyPassContext {
    return {
      targets: { transmittance: this.transmittanceTarget, irradiance: this.irradianceTarget, scattering: this.scatteringTarget },
      slice: this.slice,
      createMaterial,
      passUnits: (target, material, costPerTexel) => this.passUnits(target, material, costPerTexel),
    }
  }

  /** The copy passes of `copyFrom`, kept for their source: compiled once, not on every copy. */
  protected copyPasses: { source: AtmosphereTextures; units: WorkUnit[] } | null = null

  /**
   * Copies another set's generated textures into these, in a few GPU passes run at once (three tiny copy shaders), with its statistics (`generationTimeMilliseconds`, `loadedFromCache`...). Both sets must
   * have the same sizes and scattering type. For loading textures aside and swapping them in a single frame, so the
   * sky on screen never shows half-written textures (`Atmosphere.reload`).
   */
  copyFrom(renderer: Renderer, source: AtmosphereTextures): void {
    if (this.copyPasses?.source !== source) {
      for (const unit of this.copyPasses?.units ?? []) unit.material.dispose()

      const material = (fragment: Node) => {
        const result = new NodeMaterial()

        result.name = 'AtmosphereTexturesCopy'
        result.fragmentNode = fragment
        result.depthTest = false
        result.depthWrite = false

        return result
      }

      this.copyPasses = { source, units: createCopyUnits(this.copyPassContext(material), source) }
    }

    this.runUnits(renderer, this.copyPasses.units)
    this.generationTimeMilliseconds = source.generationTimeMilliseconds
    this.generationFrames = source.generationFrames
    this.loadedFromCache = source.loadedFromCache
    this.loadedFromPrecomputed = source.loadedFromPrecomputed
  }

  /** Reads the lookup textures back from the GPU, RGBA, rows in WebGPU's order. They must be generated. */
  readBack(renderer: Renderer): Promise<AtmosphereTextureData> {
    return readLookupTargets(renderer, { transmittance: this.transmittanceTarget, irradiance: this.irradianceTarget, scattering: this.scatteringTarget })
  }

  /**
   * Reads the generated textures back and stores them, unless `signal` aborts. Failures (a backend that
   * cannot read half floats back, a full quota) only skip caching, and so does data that cannot be right
   * (see `isPlausible`): a bad readback must never be served on every later visit.
   */
  protected async store(renderer: Renderer, cache: AtmosphereTextureCache, key: string, signal?: AbortSignal): Promise<void> {
    try {
      const data = await this.readBack(renderer)

      if (signal?.aborted === true) return

      if (!isPlausible(data)) {
        console.warn('Atmosphere: the lookup textures read back wrong; not caching them.')

        return
      }

      await cache.write(key, data)
    } catch (error) {
      if (signal?.aborted !== true) console.warn('Atmosphere: could not cache the lookup textures.', error)
    }
  }

  dispose(): void {
    this.transmittanceTarget.dispose()
    this.scatteringTarget.dispose()
    this.irradianceTarget.dispose()
    for (const unit of this.copyPasses?.units ?? []) unit.material.dispose()

    this.copyPasses = null
    // The quad's geometry is shared by every QuadMesh in three: not ours to dispose.
    this.placeholderMaterial.dispose()
  }
}
