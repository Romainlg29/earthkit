import type { Material } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

/** The part of three's `Pipelines` (r187) that `enableBackgroundCompilation` wraps. */
interface RenderPipelines {
  getForRender(renderObject: { material: Material | null }, promises?: Promise<void>[] | null): object
  isReady(renderObject: { material: Material | null }): boolean
}

/** The part of three's backends (r187) that `enableBackgroundCompilation` wraps. */
interface PipelineBackend {
  destroyPipeline(pipeline: object): void
}

/** What `compileInBackground` keeps for a marked material. */
interface BackgroundMaterial {
  /** Called once the pipeline is ready, then null (null too when nothing waits). */
  onReady: (() => void) | null
  /** Whether only its compiles before its first draw run in the background (`onlyBeforeFirstDraw`). */
  onlyBeforeFirstDraw: boolean
  /** Whether it has been drawn. */
  drawn: boolean
}

/** Options of `compileInBackground`. */
export interface BackgroundCompilationOptions {
  /** Called once, when the pipeline is ready (at its first draw if it already was): request a frame there when the app renders on demand. */
  onReady?: () => void
  /**
   * Compile in the background only until the material has been drawn: a later change of its shader then compiles at
   * once, as before, so what is on screen never disappears. For materials of objects that appear (tiles), where being
   * missing until compiled is what loading looks like anyway. Default false.
   */
  onlyBeforeFirstDraw?: boolean
}

const backgroundMaterials = new WeakMap<Material, BackgroundMaterial>()
/** Pipelines compiling in the background on every renderer, and what to call when each settles. */
let pendingCompilations = 0
const settledListeners = new Set<() => void>()
/** The pipelines still compiling in the background, with the promise that settles when they are done. */
const compilingPipelines = new WeakMap<object, Promise<unknown>>()
const wrappedPipelines = new WeakSet<RenderPipelines>()
// Reused for every marked draw: `getForRender` only fills it while it creates a pipeline, and it is read at once.
const startedCompilations: Promise<void>[] = []

/**
 * Marks a material whose shader compiles in the background: the renderer skips its draws until the GPU pipeline is
 * ready instead of blocking the frame while the driver compiles it (on WebGL 2 only where the browser offers
 * `KHR_parallel_shader_compile`; elsewhere it compiles at once, as before). For a pass that can be missing for a few
 * frames, such as a layer drawn into its own render target, never for one whose output must exist on its first frame
 * (a texture generated once, a read back). The earth turns it on for its renderer in `update`, and counts as loading
 * (no `load` or `idle` event) while a pipeline compiles. Marking a material again replaces its options.
 */
export function compileInBackground(material: Material, options: BackgroundCompilationOptions = {}): void {
  backgroundMaterials.set(material, { onReady: options.onReady ?? null, onlyBeforeFirstDraw: options.onlyBeforeFirstDraw ?? false, drawn: false })
}

/** Whether `compileInBackground` marked this material. */
export function compilesInBackground(material: Material): boolean {
  return backgroundMaterials.has(material)
}

/** The number of pipelines compiling in the background, on every renderer. */
export function backgroundCompilationsPending(): number {
  return pendingCompilations
}

/** Calls `listener` each time a pipeline compiled in the background settles. Returns the function that removes it. */
export function onBackgroundCompilationSettled(listener: () => void): () => void {
  settledListeners.add(listener)
  return () => void settledListeners.delete(listener)
}

/**
 * Makes the renderer compile the materials marked with `compileInBackground` asynchronously, as `compileAsync` does.
 * Returns false while the renderer is not initialised yet. Calling it again for the same renderer does nothing. Wraps
 * three r187's private `Pipelines.getForRender` and its backend's `destroyPipeline` (a pipeline released while it
 * compiles is destroyed once it is done: three's WebGL 2 backend would otherwise poll the deleted program forever).
 */
export function enableBackgroundCompilation(renderer: WebGPURenderer): boolean {
  const internals = renderer as unknown as { _pipelines?: RenderPipelines | null; backend?: PipelineBackend | null }
  const pipelines = internals._pipelines
  const backend = internals.backend
  if (pipelines === undefined || pipelines === null || backend === undefined || backend === null) return false
  if (wrappedPipelines.has(pipelines)) return true
  wrappedPipelines.add(pipelines)
  const getForRender = pipelines.getForRender
  pipelines.getForRender = function (renderObject, promises = null) {
    const material = renderObject.material
    const marked = promises === null && material !== null ? backgroundMaterials.get(material) : undefined
    if (marked === undefined || (marked.onlyBeforeFirstDraw && marked.drawn)) return getForRender.call(this, renderObject, promises)
    startedCompilations.length = 0
    const pipeline = getForRender.call(this, renderObject, startedCompilations)
    if (startedCompilations.length > 0) {
      const done = Promise.all(startedCompilations)
      startedCompilations.length = 0
      compilingPipelines.set(pipeline, done)
      pendingCompilations++
      void done.then(() => {
        compilingPipelines.delete(pipeline)
        pendingCompilations--
        notifyReady(marked)
        for (const listener of settledListeners) listener()
      })
    } else if (!compilingPipelines.has(pipeline) && this.isReady(renderObject)) {
      // Drawn this frame (`_renderObjectDirect` draws when ready).
      marked.drawn = true
      notifyReady(marked)
    }
    return pipeline
  }
  const destroyPipeline = backend.destroyPipeline
  backend.destroyPipeline = function (pipeline) {
    const compiling = compilingPipelines.get(pipeline)
    if (compiling === undefined) destroyPipeline.call(this, pipeline)
    else void compiling.then(() => destroyPipeline.call(this, pipeline))
  }
  return true
}

function notifyReady(marked: BackgroundMaterial): void {
  const onReady = marked.onReady
  if (onReady === null) return
  marked.onReady = null
  onReady()
}
