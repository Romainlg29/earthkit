import { float, vec4 } from 'three/tsl'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Earth } from '../src/core/Earth.js'
import { EarthRenderPipeline } from '../src/core/EarthRenderPipeline.js'
import { createCamera, fakeAtmosphere, fakeRenderPipeline, fakeScenePass } from './helpers/renderPassesHelpers.js'

afterEach(() => vi.restoreAllMocks())

/** A pipeline attached with `'auto'`, and a function that draws frames of a given interval. */
const attachAutomatic = () => {
  const earth = new Earth()
  const render = vi.fn()
  const renderPipeline = Object.assign(fakeRenderPipeline(), { render })
  const scenePass = fakeScenePass(vec4(0.5) as never, float(0) as never)
  const pipeline = new EarthRenderPipeline(earth, { atmosphere: fakeAtmosphere().atmosphere, resolutionScale: 'auto' })
  const loading = { loaded: false }

  Object.defineProperty(earth, 'loaded', { get: () => loading.loaded })
  pipeline.attach(renderPipeline, scenePass, createCamera())
  const frames = (count: number, seconds: number) => {
    for (let frame = 0; frame < count; frame++) {
      earth.frameIntervalSeconds = seconds
      renderPipeline.render()
    }
  }

  return { pipeline, render, renderPipeline, scenePass, loading, frames }
}

describe('EarthRenderPipeline, render scale', () => {
  /** The scale of FXAA's input, the composite's target, in the output shown. */
  const compositeScale = (pipeline: EarthRenderPipeline): number | undefined => {
    const { shown } = pipeline as unknown as { shown: { resources: Array<{ isRTTNode?: boolean; getResolutionScale?: () => number }> } }

    return shown.resources.find(resource => resource.isRTTNode === true)?.getResolutionScale?.()
  }

  it('refuses a scale out of (0, 1], stating the fix', () => {
    expect(() => new EarthRenderPipeline(new Earth(), { resolutionScale: 0 })).toThrow(/resolutionScale must be 'auto' or a number in \(0, 1\]/)
    expect(() => new EarthRenderPipeline(new Earth(), { resolutionScale: 1.5 })).toThrow(/pass 1/)
  })

  it("sizes the scene pass and the composite's target, and a change resizes them without a rebuild", () => {
    const earth = new Earth()
    const renderPipeline = fakeRenderPipeline()
    const scenePass = fakeScenePass(vec4(0.5) as never, float(0) as never)
    const pipeline = new EarthRenderPipeline(earth, { atmosphere: fakeAtmosphere().atmosphere, resolutionScale: 0.7 })

    pipeline.attach(renderPipeline, scenePass, createCamera())
    expect(scenePass.setResolutionScale).toHaveBeenLastCalledWith(0.7)
    expect(compositeScale(pipeline)).toBe(0.7)
    const output = renderPipeline.outputNode

    renderPipeline.needsUpdate = false
    pipeline.resolutionScale = 0.85
    expect(pipeline.currentResolutionScale).toBe(0.85)
    expect(scenePass.setResolutionScale).toHaveBeenLastCalledWith(0.85)
    expect(compositeScale(pipeline)).toBe(0.85)
    expect(renderPipeline.outputNode).toBe(output)
    expect(renderPipeline.needsUpdate).toBe(false)
    pipeline.dispose()
  })

  it("leaves the scene pass's own scale alone at 1", () => {
    const scenePass = fakeScenePass(vec4(0.5) as never, float(0) as never)

    new EarthRenderPipeline(new Earth()).attach(fakeRenderPipeline(), scenePass, createCamera())
    expect(scenePass.setResolutionScale).not.toHaveBeenCalled()
  })

  it("with 'auto', lowers the scale from the frames the earth asked for once it has loaded, and stops measuring when detached", () => {
    const { pipeline, render, renderPipeline, scenePass, loading, frames } = attachAutomatic()
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})

    frames(120, 0.05)
    expect(pipeline.currentResolutionScale).toBe(1) // not loaded yet
    loading.loaded = true
    frames(60, Number.NaN)
    expect(pipeline.currentResolutionScale).toBe(1) // pauses
    frames(60, 0.05)
    expect(render).toHaveBeenCalledTimes(240)
    expect(pipeline.currentResolutionScale).toBe(0.85)
    expect(scenePass.setResolutionScale).toHaveBeenLastCalledWith(0.85)
    expect(compositeScale(pipeline)).toBe(0.85)
    expect(info).toHaveBeenCalledWith(expect.stringContaining("'auto' draws the scene at 0.85"))

    pipeline.detach()
    expect(renderPipeline.render).toBe(render)
  })
})
