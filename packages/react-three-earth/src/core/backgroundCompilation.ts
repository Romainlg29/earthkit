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

/** The marked materials, with what to call once their pipeline is ready (null once called, or when nothing waits). */
const backgroundMaterials = new WeakMap<Material, (() => void) | null>()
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
 * (a texture generated once, a read back). `onReady` is called once, when the pipeline is ready (at its first draw if
 * it already was): request a frame there when the app renders on demand. The earth turns it on for its renderer in
 * `update`.
 */
export function compileInBackground(material: Material, onReady?: () => void): void {
  backgroundMaterials.set(material, onReady ?? null)
}

/** Whether `compileInBackground` marked this material. */
export function compilesInBackground(material: Material): boolean {
  return backgroundMaterials.has(material)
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
    if (promises !== null || material === null || !backgroundMaterials.has(material)) return getForRender.call(this, renderObject, promises)
    startedCompilations.length = 0
    const pipeline = getForRender.call(this, renderObject, startedCompilations)
    if (startedCompilations.length > 0) {
      const done = Promise.all(startedCompilations)
      startedCompilations.length = 0
      compilingPipelines.set(pipeline, done)
      void done.then(() => {
        compilingPipelines.delete(pipeline)
        notifyReady(material)
      })
    } else if (backgroundMaterials.get(material) != null && !compilingPipelines.has(pipeline) && this.isReady(renderObject)) {
      notifyReady(material)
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

function notifyReady(material: Material): void {
  const onReady = backgroundMaterials.get(material)
  if (onReady == null) return
  backgroundMaterials.set(material, null)
  onReady()
}
