import type { RenderTarget } from 'three'
import type { PassNode, Renderer } from 'three/webgpu'

/** The part of three r187's `WebGPURenderer` read here. */
type FrameBufferCopier = Pick<Renderer, 'getRenderTarget' | 'copyFramebufferToTexture'> & { backend?: unknown }

/** The targets whose multisampled colour is dropped after each pass, and how to ask for the frame that keeps it again. */
const discarding = new WeakMap<RenderTarget, () => void>()
/** The targets a material read back from: their colour stays stored. */
const keptForCopies = new WeakSet<RenderTarget>()
const watched = new WeakSet<FrameBufferCopier>()

const isWebGPU = (renderer: FrameBufferCopier): boolean => {
  return (renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true
}

/**
 * Drops the scene pass's multisampled colour once resolved, which three keeps in memory and writes back every frame by
 * default: with 4 samples, 32 bytes per pixel. Kept again from the first frame a material reads the picture under it
 * (`viewportTexture`, `transmission`), which resumes the pass: that one frame is drawn without what it reads. A pass that
 * drops its multisampled depth too keeps both from then on.
 *
 * @internal
 */
export const discardMultisampledColor = (scenePass: PassNode, renderer: FrameBufferCopier, requestFrame: () => void): void => {
  const target = scenePass.renderTarget as RenderTarget | undefined

  // A pass that adds to what it drew before (no clear of its colour) reads it back.
  if (target === undefined || !isWebGPU(renderer) || !scenePass.autoClear || !scenePass.autoClearColor) return

  watchFrameBufferCopies(renderer)
  discarding.set(target, requestFrame)
  if (!target.storeMultisampledColorBuffer || keptForCopies.has(target)) return

  target.storeMultisampledColorBuffer = false
  // Made again by the next frame, for the tile memory alone where the browser can.
  target.dispose()
}

const watchFrameBufferCopies = (renderer: FrameBufferCopier): void => {
  if (watched.has(renderer)) return

  watched.add(renderer)
  const copyFramebufferToTexture = renderer.copyFramebufferToTexture

  renderer.copyFramebufferToTexture = function (this: Renderer, ...parameters: Parameters<typeof copyFramebufferToTexture>): void {
    const target = renderer.getRenderTarget() as RenderTarget | null
    const dropped = target !== null && target.samples > 1 && !target.storeMultisampledColorBuffer
    const requestFrame = dropped ? discarding.get(target) : undefined

    if (target === null || requestFrame === undefined) {
      copyFramebufferToTexture.apply(this, parameters)

      return
    }

    if (keptForCopies.has(target)) return

    keptForCopies.add(target)
    // After this frame: its passes are being recorded with the target as it is.
    queueMicrotask(() => {
      target.storeMultisampledColorBuffer = true
      target.storeMultisampledDepthBuffer = true
      target.dispose()
      requestFrame()
    })
  }
}
