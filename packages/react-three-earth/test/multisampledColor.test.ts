import { FramebufferTexture, RenderTarget } from 'three'
import type { PassNode, Renderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import { discardMultisampledColor } from '../src/core/multisampledColor.js'

const createRenderer = (webGPU = true) => {
  const copy = vi.fn()
  let current: RenderTarget | null = null

  return {
    copy,
    setCurrent: (target: RenderTarget | null) => void (current = target),
    renderer: { backend: { isWebGPUBackend: webGPU }, getRenderTarget: () => current, copyFramebufferToTexture: copy } as unknown as Renderer,
  }
}
const createPass = (autoClear = true, autoClearColor = true) => {
  const renderTarget = new RenderTarget(4, 4, { samples: 4 })

  return { renderTarget, pass: { renderTarget, autoClear, autoClearColor } as unknown as PassNode }
}

describe('discardMultisampledColor', () => {
  it('drops the samples of a pass that starts from a clear, under WebGPU only', () => {
    const cleared = createPass()
    const adding = createPass(false)
    const addingColor = createPass(true, false)
    const webGL = createPass()

    discardMultisampledColor(cleared.pass, createRenderer().renderer, vi.fn())
    discardMultisampledColor(adding.pass, createRenderer().renderer, vi.fn())
    discardMultisampledColor(addingColor.pass, createRenderer().renderer, vi.fn())
    discardMultisampledColor(webGL.pass, createRenderer(false).renderer, vi.fn())
    expect(cleared.renderTarget.storeMultisampledColorBuffer).toBe(false)
    expect(adding.renderTarget.storeMultisampledColorBuffer).toBe(true)
    expect(addingColor.renderTarget.storeMultisampledColorBuffer).toBe(true)
    expect(webGL.renderTarget.storeMultisampledColorBuffer).toBe(true)
  })

  it('keeps the samples from the first read of the picture under a material, for good', async () => {
    const { renderer, copy, setCurrent } = createRenderer()
    const { pass, renderTarget } = createPass()
    const requestFrame = vi.fn()
    const texture = new FramebufferTexture(4, 4)

    // As the translucent pass has it: a resumed pass loads its depth too.
    renderTarget.storeMultisampledDepthBuffer = false
    discardMultisampledColor(pass, renderer, requestFrame)
    setCurrent(renderTarget)
    renderer.copyFramebufferToTexture(texture)
    // Not in the frame being recorded: the pass cannot be resumed there.
    expect(copy).not.toHaveBeenCalled()
    expect(renderTarget.storeMultisampledColorBuffer).toBe(false)
    await Promise.resolve()
    expect(renderTarget.storeMultisampledColorBuffer).toBe(true)
    expect(renderTarget.storeMultisampledDepthBuffer).toBe(true)
    expect(requestFrame).toHaveBeenCalledOnce()
    renderer.copyFramebufferToTexture(texture)
    expect(copy).toHaveBeenCalledOnce()
    discardMultisampledColor(pass, renderer, requestFrame)
    expect(renderTarget.storeMultisampledColorBuffer).toBe(true)
  })

  it('leaves the copies of other targets alone', () => {
    const { renderer, copy, setCurrent } = createRenderer()

    discardMultisampledColor(createPass().pass, renderer, vi.fn())
    setCurrent(null)
    renderer.copyFramebufferToTexture(new FramebufferTexture(4, 4))
    expect(copy).toHaveBeenCalledOnce()
  })
})
