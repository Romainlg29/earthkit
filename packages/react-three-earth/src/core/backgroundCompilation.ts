import type { Material, Object3D } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

/** The part of three's `Pipelines` (r187) that `enableBackgroundCompilation` wraps. */
interface RenderPipelines {
  get(renderObject: object): { pipeline?: object }
  getForRender(renderObject: { material: Material | null }, promises?: Promise<void>[] | null): object
  isReady(renderObject: { material: Material | null }): boolean
  _releasePipeline(pipeline: ReleasedPipeline): void
  _releaseProgram(program: UsedProgram): void
  dispose(): void
}

/** A shader stage three counts users of (`ProgrammableStage`, r187). */
interface UsedProgram {
  usedTimes: number
}

/** A pipeline three counts users of (r187): render pipelines hold two stages, compute ones one. */
interface ReleasedPipeline extends UsedProgram {
  vertexProgram?: UsedProgram
  fragmentProgram?: UsedProgram
  computeProgram?: UsedProgram
}

/** How long a pipeline nothing draws with any more is kept, in case its objects come back. */
const PIPELINE_RETENTION_MILLISECONDS = 60_000
/** The most pipelines kept unused at once: past it, the longest unused go first. */
const MAXIMUM_RETAINED_PIPELINES = 64

/** The pipelines and stages of one renderer that three released, kept until `releaseUnusedPipelines` lets them go. */
interface RetainedPipelines {
  /** Whether a pipeline or a stage came or went since `releaseUnheldPrograms` last looked: only then can a stage have lost its last holder. */
  changed: boolean
  /** No kept pipeline was released before this, so until it is due there is nothing to walk the map for. */
  oldestReleasedAt: number
  pipelines: Map<ReleasedPipeline, number>
  programs: Map<UsedProgram, number>
  releasePipeline: (pipeline: ReleasedPipeline) => void
  releaseProgram: (program: UsedProgram) => void
}

const retainedPipelines = new WeakMap<object, RetainedPipelines>()

/** The part of three's backends (r187) that `enableBackgroundCompilation` wraps. */
interface PipelineBackend {
  destroyPipeline(pipeline: object): void
}

/**
 * Materials that compile in the background only until one of them has been drawn (`onlyBeforeFirstDraw`): the tiles of a
 * terrain share one pipeline per shader, so once some are on screen a change of shader must compile at once for all of
 * them. Were one still compiling in the background, the others would find its pipeline unready and vanish meanwhile.
 *
 * @example
 * ```ts
 * import { BackgroundCompilationGroup, compileInBackground } from '@earthkit/globe/rendering'
 * import type { Material } from 'three'
 *
 * declare const tileMaterials: Material[]
 *
 * // Tiles that share one shader compile in the background until the first of them is on screen.
 * const group = new BackgroundCompilationGroup()
 * for (const material of tileMaterials) compileInBackground(material, { onlyBeforeFirstDraw: group })
 * ```
 */
export class BackgroundCompilationGroup {
  /** Whether a material of the group has been drawn. Set by the renderer `enableBackgroundCompilation` wraps. */
  drawn = false
  /** Called once, on the group's first draw (`whenFirstDrawn`). @internal */
  readonly firstDrawListeners = new Set<() => void>()
}

/**
 * Whether the materials of `group` still wait for their first draw while a mesh of `object` is shown: the frame a mesh
 * appears, its compile has not started yet (the renderer asks for the pipeline in that frame's render, after `update`),
 * so an owner reports itself loading meanwhile, and `load` or `idle` wait for it to be drawn.
 *
 * @internal
 */
export const waitingForFirstDraw = (group: BackgroundCompilationGroup, object: Object3D): boolean => {
  if (group.drawn) return false

  let current: Object3D | null = object
  let root: Object3D = object

  while (current !== null) {
    if (!current.visible) return false

    root = current
    current = current.parent
  }

  if ((root as Object3D & { isScene?: boolean }).isScene !== true) return false

  let shown = false

  object.traverseVisible(child => {
    if ((child as Object3D & { isMesh?: boolean }).isMesh === true) shown = true
  })

  return shown
}

/** What `compileInBackground` keeps for a marked material. */
interface BackgroundMaterial {
  /** Called once the pipeline is ready, then null (null too when nothing waits). */
  onReady: (() => void) | null
  /** Its group with `onlyBeforeFirstDraw`, else null. */
  group: BackgroundCompilationGroup | null
  /** Compiled ahead of its use (`compileAhead`): nothing on screen waits for it. */
  ahead: boolean
  /** Whether its last draw was skipped, its pipeline still compiling. */
  compiling: boolean
}

/** Options of `compileInBackground`. */
export interface BackgroundCompilationOptions {
  /** Called once, when the pipeline is ready (at its first draw if it already was): request a frame there when the app renders on demand. */
  onReady?: () => void
  /**
   * Compile in the background only until the material (true), or any material of the group, has been drawn: a later
   * change of shader then compiles at once, as before, so what is on screen never disappears. For materials of objects
   * that appear (tiles), where being missing until compiled is what loading looks like anyway. Default false.
   */
  onlyBeforeFirstDraw?: boolean | BackgroundCompilationGroup
}

const backgroundMaterials = new WeakMap<Material, BackgroundMaterial>()
/** Pipelines compiling in the background on every renderer, and what to call when each settles. */
let pendingCompilations = 0
const settledListeners = new Set<() => void>()
/** The pipelines still compiling in the background, with the promise that settles when they are done. */
const compilingPipelines = new WeakMap<object, Promise<unknown>>()
const wrappedPipelines = new WeakSet<RenderPipelines>()
let anyRendererWrapped = false
// Reused for every marked draw: `getForRender` only fills it while it creates a pipeline, and it is read at once.
const startedCompilations: Promise<void>[] = []
/** Draws of marked materials skipped because their pipeline still compiled, on every renderer, ever. */
let skippedDraws = 0

/**
 * Marks a material whose shader compiles in the background: the renderer skips its draws until the GPU pipeline is
 * ready instead of blocking the frame while the driver compiles it (on WebGL 2 only where the browser offers
 * `KHR_parallel_shader_compile`; elsewhere it compiles at once, as before). For a pass that can be missing for a few
 * frames, such as a layer drawn into its own render target, never for one whose output must exist on its first frame
 * (a texture generated once, a read back). The earth turns it on for its renderer in `update`, and counts as loading
 * (no `load` or `idle` event) while a pipeline compiles. Marking a material again replaces its options.
 *
 * @example
 * ```ts
 * import { compileInBackground } from '@earthkit/globe/rendering'
 * import type { Material } from 'three'
 *
 * declare const material: Material
 * declare function requestFrame(): void
 *
 * compileInBackground(material, { onReady: requestFrame })
 * ```
 */
export const compileInBackground = (material: Material, options: BackgroundCompilationOptions = {}): void => {
  const { onReady = null, onlyBeforeFirstDraw = false } = options
  const group = onlyBeforeFirstDraw === false ? null : onlyBeforeFirstDraw === true ? new BackgroundCompilationGroup() : onlyBeforeFirstDraw

  backgroundMaterials.set(material, { onReady, group, ahead: false, compiling: false })
}

/**
 * Marks a stand-in's material, whose shader compiles in the background before anything on screen needs it: unlike with
 * `compileInBackground`, the earth does not count as loading meanwhile, and no draw counts as skipped.
 *
 * @internal
 */
export const compileAhead = (material: Material): void => {
  backgroundMaterials.set(material, { onReady: null, group: null, ahead: true, compiling: false })
}

/**
 * Whether the last draw of a marked material was skipped and its pipeline still compiles.
 *
 * @internal
 */
export const isCompiling = (material: Material): boolean => {
  return backgroundMaterials.get(material)?.compiling === true
}

/**
 * Whether the material's compilation group has been drawn; when not, `listener` is called once it is. True for a material
 * in no group, and while no renderer compiles in the background (nothing records a first draw then).
 *
 * @internal
 */
export const whenFirstDrawn = (material: Material, listener: () => void): boolean => {
  const group = backgroundMaterials.get(material)?.group ?? null

  if (group === null || group.drawn || !anyRendererWrapped) return true

  group.firstDrawListeners.add(listener)

  return false
}

/**
 * Takes the mark of `compileInBackground` off: the material's next draw compiles at once, as unmarked ones do.
 *
 * @internal
 */
export const stopCompilingInBackground = (material: Material): void => {
  backgroundMaterials.delete(material)
}

/**
 * Whether `compileInBackground` marked this material.
 *
 * @example
 * ```ts
 * import { compileInBackground, compilesInBackground } from '@earthkit/globe/rendering'
 * import type { Material } from 'three'
 *
 * declare const material: Material
 *
 * compileInBackground(material)
 * const marked = compilesInBackground(material) // true
 * ```
 */
export const compilesInBackground = (material: Material): boolean => {
  return backgroundMaterials.has(material)
}

/**
 * The number of pipelines compiling in the background, on every renderer, plus the earths' outputs waiting for their
 * composite to compile (an earth counts them all as loading).
 *
 * @example
 * ```ts
 * import { backgroundCompilationsPending } from '@earthkit/globe/rendering'
 *
 * // Hold a loading screen while shaders are still compiling.
 * const stillCompiling = backgroundCompilationsPending() > 0
 * ```
 */
export const backgroundCompilationsPending = (): number => {
  return pendingCompilations
}

/**
 * Counts a wait in `backgroundCompilationsPending` until the returned function is called (once; later calls do
 * nothing): for what is not on screen until a material compiles, before its pipeline has been asked for.
 *
 * @internal
 */
export const holdBackgroundCompilation = (): (() => void) => {
  pendingCompilations++
  let held = true

  return () => {
    if (!held) return

    held = false
    pendingCompilations--
  }
}

/**
 * Calls `listener` each time a pipeline compiled in the background settles. Returns the function that removes it.
 *
 * @example
 * ```ts
 * import { onBackgroundCompilationSettled } from '@earthkit/globe/rendering'
 *
 * declare function requestFrame(): void
 *
 * // An app that renders on demand draws again when a pipeline is ready.
 * const stopListening = onBackgroundCompilationSettled(requestFrame)
 * stopListening()
 * ```
 */
export const onBackgroundCompilationSettled = (listener: () => void): (() => void) => {
  settledListeners.add(listener)

  return () => void settledListeners.delete(listener)
}

/**
 * How many draws of materials marked with `compileInBackground` the renderers have skipped so far because their pipeline
 * still compiled. Compare it before and after a render into a texture that must be whole (a composite): when it went up,
 * something is missing from it; draw it again once `onBackgroundCompilationSettled` calls.
 *
 * @internal
 */
export const backgroundDrawsSkipped = (): number => {
  return skippedDraws
}

/**
 * Makes the renderer compile the materials marked with `compileInBackground` asynchronously, as `compileAsync` does.
 * Returns false while the renderer is not initialised yet. Calling it again for the same renderer does nothing. Wraps
 * three r187's private `Pipelines.getForRender` and its backend's `destroyPipeline` (a pipeline released while it
 * compiles is destroyed once it is done: three's WebGL 2 backend would otherwise poll the deleted program forever).
 *
 * @example
 * ```ts
 * import { enableBackgroundCompilation } from '@earthkit/globe/rendering'
 * import type { WebGPURenderer } from 'three/webgpu'
 *
 * declare const renderer: WebGPURenderer
 *
 * // An earth does this for its own renderer; call it for a renderer you draw materials with yourself.
 * const enabled = enableBackgroundCompilation(renderer) // false until the renderer is initialised
 * ```
 */
export const enableBackgroundCompilation = (renderer: WebGPURenderer): boolean => {
  const internals = renderer as unknown as { _pipelines?: RenderPipelines | null; backend?: PipelineBackend | null }
  const pipelines = internals._pipelines
  const backend = internals.backend

  if (pipelines === undefined || pipelines === null || backend === undefined || backend === null) return false

  if (wrappedPipelines.has(pipelines)) return true

  wrappedPipelines.add(pipelines)
  anyRendererWrapped = true
  const getForRender = pipelines.getForRender

  pipelines.getForRender = function (renderObject, promises = null) {
    const material = renderObject.material
    const marked = promises === null && material !== null ? backgroundMaterials.get(material) : undefined

    if (marked === undefined || marked.group?.drawn === true) return getForRender.call(this, renderObject, promises)

    startedCompilations.length = 0
    const pipeline = getForRender.call(this, renderObject, startedCompilations)

    if (startedCompilations.length > 0) {
      const done = Promise.all(startedCompilations)

      startedCompilations.length = 0
      compilingPipelines.set(pipeline, done)
      if (!marked.ahead) pendingCompilations++

      const settle = (): void => {
        compilingPipelines.delete(pipeline)
        if (!marked.ahead) pendingCompilations--

        // Only for the pipeline the object draws with now, compiled: one replaced meanwhile (a change of shader) or a failed
        // compile leaves `onReady` to the draw that finds the current one ready.
        if (this.get(renderObject).pipeline === pipeline && this.isReady(renderObject)) notifyReady(marked)

        for (const listener of settledListeners) listener()
      }

      // Three settles its own promises on a failed compile; a throw in its completion settles here too, so the count drops.
      void done.then(settle, settle)
      skipDraw(marked)
    } else if (compilingPipelines.has(pipeline)) {
      skipDraw(marked)
    } else if (this.isReady(renderObject)) {
      // Drawn this frame (`_renderObjectDirect` draws when ready).
      if (marked.group !== null) markDrawn(marked.group)

      notifyReady(marked)
    }

    return pipeline
  }
  retainReleasedPipelines(pipelines)
  const destroyPipeline = backend.destroyPipeline

  backend.destroyPipeline = function (pipeline) {
    const compiling = compilingPipelines.get(pipeline)

    if (compiling === undefined) destroyPipeline.call(this, pipeline)
    else void compiling.then(() => destroyPipeline.call(this, pipeline))
  }

  return true
}

/**
 * Keeps what three releases once nothing draws with it (r187's private `Pipelines._releasePipeline` and
 * `_releaseProgram`): objects that go and come back (a scatter placed again, tiles reloaded, a layer switched off and on)
 * would otherwise compile their shader again, at once, in the frame they come back. Three finds a kept pipeline in its
 * cache, by the same key, and counts it used again. `releaseUnusedPipelines` lets go of those left unused.
 */
const retainReleasedPipelines = (pipelines: RenderPipelines): void => {
  const retained: RetainedPipelines = {
    changed: false,
    oldestReleasedAt: Number.POSITIVE_INFINITY,
    pipelines: new Map(),
    programs: new Map(),
    releasePipeline: pipelines._releasePipeline,
    releaseProgram: pipelines._releaseProgram,
  }

  retainedPipelines.set(pipelines, retained)
  // Deleted first, so that the maps stay in order of release, oldest first.
  pipelines._releasePipeline = pipeline => {
    const releasedAt = performance.now()

    retained.pipelines.delete(pipeline)
    retained.pipelines.set(pipeline, releasedAt)
    retained.oldestReleasedAt = Math.min(retained.oldestReleasedAt, releasedAt)
    retained.changed = true
    // Bounded even with no earth updating the renderer any more (one unmounted while the renderer draws on).
    if (retained.pipelines.size > MAXIMUM_RETAINED_PIPELINES) releaseRetained(pipelines, retained, Infinity, MAXIMUM_RETAINED_PIPELINES)
  }
  pipelines._releaseProgram = program => {
    retained.programs.delete(program)
    retained.programs.set(program, performance.now())
    retained.changed = true
  }
  const dispose = pipelines.dispose

  pipelines.dispose = function () {
    // Three drops its caches: what they held is gone with the renderer.
    retained.pipelines.clear()
    retained.programs.clear()
    dispose.call(this)
  }
}

/**
 * Releases the pipelines and shader stages of the renderer that nothing has drawn with for `retentionMilliseconds`, and
 * the longest unused past `maximumRetained`; forgets those used again. `Earth.update` calls it every frame (cheap: a
 * few comparisons while some are kept). Does nothing for a renderer `enableBackgroundCompilation` has not wrapped.
 *
 * @internal
 * @hot
 */
export const releaseUnusedPipelines = (
  renderer: WebGPURenderer,
  now = performance.now(),
  retentionMilliseconds = PIPELINE_RETENTION_MILLISECONDS,
  maximumRetained = MAXIMUM_RETAINED_PIPELINES,
): void => {
  const pipelines = (renderer as unknown as { _pipelines?: RenderPipelines | null })._pipelines
  const retained = pipelines == null ? undefined : retainedPipelines.get(pipelines)

  if (pipelines == null || retained === undefined || (retained.pipelines.size === 0 && retained.programs.size === 0)) return

  const releasedBy = now - retentionMilliseconds

  // Walking the maps allocates their iterators: only when a pipeline or stage came or went, one is due or there are too many.
  if (!retained.changed && retained.oldestReleasedAt > releasedBy && retained.pipelines.size <= maximumRetained) return

  releaseRetained(pipelines, retained, releasedBy, maximumRetained)
}

/** Releases the kept pipelines released at or before `releasedBy`, and the oldest past `maximumRetained`; then their stages. */
const releaseRetained = (pipelines: RenderPipelines, retained: RetainedPipelines, releasedBy: number, maximumRetained: number): void => {
  // Those used again first, so that they do not count against the most kept.
  for (const pipeline of retained.pipelines.keys()) {
    if (pipeline.usedTimes === 0) continue

    retained.pipelines.delete(pipeline)
    retained.changed = true
  }

  // Oldest first (in order of release), so the overflow goes from the front.
  let excess = retained.pipelines.size - maximumRetained

  for (const pipeline of retained.pipelines.keys()) {
    if (excess <= 0 && retained.pipelines.get(pipeline)! > releasedBy) break

    retained.pipelines.delete(pipeline)
    retained.changed = true
    excess--
    retained.releasePipeline.call(pipelines, pipeline)
  }

  // In order of release, so the first left is the oldest.
  retained.oldestReleasedAt = retained.pipelines.values().next().value ?? Number.POSITIVE_INFINITY

  if (!retained.changed) return

  retained.changed = false
  releaseUnheldPrograms(pipelines, retained)
}

/** Releases the stages no kept pipeline holds and nothing uses again; those used again stop being kept. */
const releaseUnheldPrograms = (pipelines: RenderPipelines, retained: RetainedPipelines): void => {
  // A stage a kept pipeline holds stays with it; the others, unused, belonged to pipelines released (by three only with
  // theirs): they go with them.
  const held = new Set<UsedProgram>()

  for (const pipeline of retained.pipelines.keys()) {
    for (const program of [pipeline.vertexProgram, pipeline.fragmentProgram, pipeline.computeProgram]) if (program !== undefined) held.add(program)
  }

  for (const program of retained.programs.keys()) {
    if (program.usedTimes > 0) retained.programs.delete(program)
    else if (!held.has(program)) {
      retained.programs.delete(program)
      retained.releaseProgram.call(pipelines, program)
    }
  }
}

/**
 * The pipelines kept unused on the renderer (`releaseUnusedPipelines`), for `inspect`.
 *
 * @internal
 */
export const retainedPipelineCount = (renderer: WebGPURenderer): number => {
  const pipelines = (renderer as unknown as { _pipelines?: RenderPipelines | null })._pipelines

  return pipelines == null ? 0 : (retainedPipelines.get(pipelines)?.pipelines.size ?? 0)
}

const skipDraw = (marked: BackgroundMaterial): void => {
  marked.compiling = true
  // A stand-in draws nothing: no picture misses it.
  if (!marked.ahead) skippedDraws++
}

const markDrawn = (group: BackgroundCompilationGroup): void => {
  group.drawn = true
  for (const listener of group.firstDrawListeners) listener()

  group.firstDrawListeners.clear()
}

const notifyReady = (marked: BackgroundMaterial): void => {
  marked.compiling = false
  const onReady = marked.onReady

  if (onReady === null) return

  marked.onReady = null
  onReady()
}
