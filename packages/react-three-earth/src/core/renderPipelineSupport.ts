import { RenderTarget, UnsignedByteType } from 'three'
import { vec4 } from 'three/tsl'
import { RenderPipeline, type RendererUtils } from 'three/webgpu'

import type { RenderPassResource } from '../plugins/renderPasses.js'

export type RendererState = RendererUtils.RendererState

/** A one-pixel pipeline and target that compile the composite's shaders aside from the frame being drawn. */
export const createCompiler = (renderer: RenderPipeline['renderer']): { pipeline: RenderPipeline; target: RenderTarget; state: RendererState | null } => {
  const pipeline = new RenderPipeline(renderer, vec4(0) as never)

  pipeline.outputColorTransform = false

  return { pipeline, target: new RenderTarget(1, 1, { type: UnsignedByteType, depthBuffer: false }), state: null }
}

/** Calls `callback` after each `renderPipeline.render()` until the returned function is called. */
export const afterRender = (renderPipeline: RenderPipeline, callback: () => void): (() => void) => {
  const render = renderPipeline.render

  renderPipeline.render = function (this: RenderPipeline) {
    render.call(this)
    callback()
  }

  return () => void (renderPipeline.render = render)
}

/** Disposes every resource, logging one that throws so the rest still go. */
export const disposeAll = (resources: readonly RenderPassResource[]): void => {
  for (const resource of resources) {
    try {
      resource.dispose()
    } catch (error) {
      console.error('EarthRenderPipeline: a render pass resource threw on dispose.', error)
    }
  }
}
