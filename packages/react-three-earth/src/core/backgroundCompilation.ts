import type { Material } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

/** The part of three's `Pipelines` (r187) that `enableBackgroundCompilation` wraps. */
interface RenderPipelines {
  getForRender(renderObject: { material: Material | null }, promises?: Promise<void>[] | null): unknown
}

const backgroundMaterials = new WeakSet<Material>()
const wrappedPipelines = new WeakSet<RenderPipelines>()
// Stands in for `compileAsync`'s list of promises: three then creates the pipeline asynchronously and skips the draw
// until it is ready. Nothing waits on the promise, so it is dropped.
const discardedPromises = { push: (): number => 0 } as unknown as Promise<void>[]

/**
 * Marks a material whose shader compiles in the background: the renderer skips its draws until the GPU pipeline is
 * ready instead of blocking the frame while the driver compiles it (on WebGL 2 only where the browser offers
 * `KHR_parallel_shader_compile`; elsewhere it compiles at once, as before). For a pass that can be missing for a few
 * frames, such as a layer drawn into its own render target, never for one whose output must exist on its first frame
 * (a texture generated once, a read back). The earth turns it on for its renderer in `update`.
 */
export function compileInBackground(material: Material): void {
  backgroundMaterials.add(material)
}

/** Whether `compileInBackground` marked this material. */
export function compilesInBackground(material: Material): boolean {
  return backgroundMaterials.has(material)
}

/**
 * Makes the renderer compile the materials marked with `compileInBackground` asynchronously, as `compileAsync` does.
 * Returns false while the renderer is not initialised yet. Calling it again for the same renderer does nothing.
 * Wraps three r187's private `Pipelines.getForRender`.
 */
export function enableBackgroundCompilation(renderer: WebGPURenderer): boolean {
  const pipelines = (renderer as unknown as { _pipelines?: RenderPipelines | null })._pipelines
  if (pipelines === undefined || pipelines === null) return false
  if (wrappedPipelines.has(pipelines)) return true
  wrappedPipelines.add(pipelines)
  const getForRender = pipelines.getForRender
  pipelines.getForRender = function (renderObject, promises = null) {
    const material = renderObject.material
    const background = promises === null && material !== null && backgroundMaterials.has(material)
    return getForRender.call(this, renderObject, background ? discardedPromises : promises)
  }
  return true
}
