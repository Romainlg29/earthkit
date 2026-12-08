import type { Material } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

/** The part of three's `Pipelines` (r187) that `enableBackgroundCompilation` wraps. */
interface RenderPipelines {
  get(renderObject: object): { pipeline?: object }
  getForRender(renderObject: { material: Material | null }, promises?: Promise<void>[] | null): object
  isReady(renderObject: { material: Material | null }): boolean
}

/** The part of three's backends (r187) that `enableBackgroundCompilation` wraps. */
interface PipelineBackend {
  destroyPipeline(pipeline: object): void
}

/**
 * Materials that compile in the background only until one of them has been drawn (`onlyBeforeFirstDraw`): the tiles of a
 * terrain share one pipeline per shader, so once some are on screen a change of shader must compile at once for all of
 * them. Were one still compiling in the background, the others would find its pipeline unready and vanish meanwhile.
 */
export class BackgroundCompilationGroup {
  /** Whether a material of the group has been drawn. Set by the renderer `enableBackgroundCompilation` wraps. */
  drawn = false
}

/** What `compileInBackground` keeps for a marked material. */
interface BackgroundMaterial {
  /** Called once the pipeline is ready, then null (null too when nothing waits). */
  onReady: (() => void) | null
  /** Its group with `onlyBeforeFirstDraw`, else null. */
  group: BackgroundCompilationGroup | null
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
  const { onReady = null, onlyBeforeFirstDraw = false } = options
  const group = onlyBeforeFirstDraw === false ? null : onlyBeforeFirstDraw === true ? new BackgroundCompilationGroup() : onlyBeforeFirstDraw
  backgroundMaterials.set(material, { onReady, group })
}

/** Takes the mark of `compileInBackground` off: the material's next draw compiles at once, as unmarked ones do. */
export function stopCompilingInBackground(material: Material): void {
  backgroundMaterials.delete(material)
}

/** Whether `compileInBackground` marked this material. */
export function compilesInBackground(material: Material): boolean {
  return backgroundMaterials.has(material)
}

/**
 * The number of pipelines compiling in the background, on every renderer, plus the earths' outputs waiting for their
 * composite to compile (an earth counts them all as loading).
 */
export function backgroundCompilationsPending(): number {
  return pendingCompilations
}

/**
 * Counts a wait in `backgroundCompilationsPending` until the returned function is called (once; later calls do
 * nothing): for what is not on screen until a material compiles, before its pipeline has been asked for.
 */
export function holdBackgroundCompilation(): () => void {
  pendingCompilations++
  let held = true
  return () => {
    if (!held) return
    held = false
    pendingCompilations--
  }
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
    if (marked === undefined || marked.group?.drawn === true) return getForRender.call(this, renderObject, promises)
    startedCompilations.length = 0
    const pipeline = getForRender.call(this, renderObject, startedCompilations)
    if (startedCompilations.length > 0) {
      const done = Promise.all(startedCompilations)
      startedCompilations.length = 0
      compilingPipelines.set(pipeline, done)
      pendingCompilations++
      const settle = (): void => {
        compilingPipelines.delete(pipeline)
        pendingCompilations--
        // Only for the pipeline the object draws with now, compiled: one replaced meanwhile (a change of shader) or a failed
        // compile leaves `onReady` to the draw that finds the current one ready.
        if (this.get(renderObject).pipeline === pipeline && this.isReady(renderObject)) notifyReady(marked)
        for (const listener of settledListeners) listener()
      }
      // Three settles its own promises on a failed compile; a throw in its completion settles here too, so the count drops.
      void done.then(settle, settle)
    } else if (!compilingPipelines.has(pipeline) && this.isReady(renderObject)) {
      // Drawn this frame (`_renderObjectDirect` draws when ready).
      if (marked.group !== null) marked.group.drawn = true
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
