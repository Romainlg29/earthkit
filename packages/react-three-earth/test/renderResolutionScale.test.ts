import { float, rtt, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'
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

/** The scale of FXAA's input, the composite's target, in the output shown. */
const compositeScale = (pipeline: EarthRenderPipeline): number | undefined => {
  const { shown } = pipeline as unknown as { shown: { resources: Array<{ isRTTNode?: boolean; getResolutionScale?: () => number }> } }

  return shown.resources.find(resource => resource.isRTTNode === true)?.getResolutionScale?.()
}

describe('EarthRenderPipeline, render scale', () => {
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
})

describe("EarthRenderPipeline, render scale of the passes' targets and the scene pass", () => {
  it("sizes the canvas-sized copies of passes before FXAA, a target FXAA is handed, and leaves a target's own scale", () => {
    type Target = ReturnType<typeof rtt>
    const earth = new Earth()
    const made: Record<'copy' | 'ownScale' | 'handed', Target | null> = { copy: null, ownScale: null, handed: null }

    // Bloom's pattern: the stage's colour copied into a target of its own, owned by the pass.
    earth.renderPasses.register({
      name: 'glow',
      stage: 'radiance',
      build: ({ color, disposeOnRebuild }) => {
        made.copy = rtt(color, null, null, { depthBuffer: false })
        made.ownScale = rtt(color, null, null, { resolutionScale: 0.5, depthBuffer: false })
        disposeOnRebuild(made.copy as never)
        disposeOnRebuild(made.ownScale as never)

        return made.copy.add(made.ownScale) as unknown as Node
      },
    })
    // A display pass that hands FXAA a texture it does not own: the composite is drawn into it.
    earth.renderPasses.register({
      name: 'handed',
      stage: 'display',
      build: ({ color }) => {
        made.handed = rtt(color, null, null, { depthBuffer: false })

        return made.handed as unknown as Node
      },
    })
    const pipeline = new EarthRenderPipeline(earth, { atmosphere: fakeAtmosphere().atmosphere, resolutionScale: 0.7 })

    pipeline.attach(fakeRenderPipeline(), fakeScenePass(vec4(0.5) as never, float(0) as never), createCamera())
    expect(made.copy!.getResolutionScale()).toBe(0.7)
    expect(made.handed!.getResolutionScale()).toBe(0.7)
    expect(made.ownScale!.getResolutionScale()).toBe(0.5)

    pipeline.resolutionScale = 1
    expect(made.copy!.getResolutionScale()).toBe(1)
    expect(made.handed!.getResolutionScale()).toBe(1)
    pipeline.resolutionScale = 0.6
    expect(made.copy!.getResolutionScale()).toBe(0.6)
    expect(made.ownScale!.getResolutionScale()).toBe(0.5)
    pipeline.dispose()
  })

  it('scales the scene pass from its own scale, given back on detach and when the pass is replaced', () => {
    const renderPipeline = fakeRenderPipeline()
    const first = fakeScenePass(vec4(0.5) as never, float(0) as never, 0.9)
    const second = fakeScenePass(vec4(0.25) as never, float(0) as never, 0.8)
    const pipeline = new EarthRenderPipeline(new Earth(), { resolutionScale: 0.7 })

    pipeline.attach(renderPipeline, first, createCamera())
    expect(first.getResolutionScale()).toBeCloseTo(0.63)
    pipeline.attach(renderPipeline, second, createCamera())
    expect(first.getResolutionScale()).toBe(0.9)
    expect(second.getResolutionScale()).toBeCloseTo(0.56)
    pipeline.resolutionScale = 1
    expect(second.getResolutionScale()).toBe(0.8)
    pipeline.resolutionScale = 0.6
    pipeline.detach()
    expect(second.getResolutionScale()).toBe(0.8)

    const third = fakeScenePass(vec4(0.125) as never, float(0) as never, 0.9)

    pipeline.attach(renderPipeline, third, createCamera())
    expect(third.getResolutionScale()).toBeCloseTo(0.54)
    pipeline.dispose()
    expect(third.getResolutionScale()).toBe(0.9)
  })
})

describe('EarthRenderPipeline, render scale with the scene pass', () => {
  it("leaves the scene pass's own scale alone at 1", () => {
    const scenePass = fakeScenePass(vec4(0.5) as never, float(0) as never)

    new EarthRenderPipeline(new Earth()).attach(fakeRenderPipeline(), scenePass, createCamera())
    expect(scenePass.setResolutionScale).not.toHaveBeenCalled()
  })

  it("with 'auto', lowers the scale from the frames the earth asked for once it has loaded, and stops measuring when detached", () => {
    const { pipeline, render, renderPipeline, scenePass, loading, frames } = attachAutomatic()
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const changes: number[] = []

    pipeline.addEventListener('resolutionscalechange', ({ resolutionScale }) => void changes.push(resolutionScale))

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
    expect(changes).toEqual([0.85])

    pipeline.detach()
    expect(renderPipeline.render).toBe(render)
  })

  it("dispatches 'resolutionscalechange' when the scale drawn changes, for a pass of the app's own", () => {
    const pipeline = new EarthRenderPipeline(new Earth(), { resolutionScale: 0.7 })
    const scales: number[] = []

    pipeline.addEventListener('resolutionscalechange', ({ resolutionScale }) => void scales.push(resolutionScale))
    pipeline.resolutionScale = 0.7
    pipeline.resolutionScale = 0.85
    pipeline.resolutionScale = 'auto'
    expect(scales).toEqual([0.85, 1])
  })
})

describe('EarthRenderPipeline, render scale and what others set', () => {
  it("tells a pass of the app's own (attachInputs) of a fixed scale when attached", () => {
    const pipeline = new EarthRenderPipeline(new Earth(), { resolutionScale: 0.7 })
    const scales: number[] = []

    pipeline.addEventListener('resolutionscalechange', ({ resolutionScale }) => void scales.push(resolutionScale))
    pipeline.attachInputs(fakeRenderPipeline(), { color: vec4(0.5) as never, depth: float(0) as never, camera: createCamera() })
    expect(scales).toEqual([0.7])
    pipeline.dispose()
  })

  it("leaves a pass's target at the scale its pass changed it to since", () => {
    const earth = new Earth()
    const made: { copy: ReturnType<typeof rtt> | null } = { copy: null }

    earth.renderPasses.register({
      name: 'glow',
      stage: 'radiance',
      build: ({ color, disposeOnRebuild }) => {
        made.copy = rtt(color, null, null, { depthBuffer: false })
        disposeOnRebuild(made.copy as never)

        return made.copy as unknown as Node
      },
    })
    const pipeline = new EarthRenderPipeline(earth, { atmosphere: fakeAtmosphere().atmosphere, resolutionScale: 0.7 })

    pipeline.attach(fakeRenderPipeline(), fakeScenePass(vec4(0.5) as never, float(0) as never), createCamera())
    expect(made.copy!.getResolutionScale()).toBe(0.7)
    made.copy!.setResolutionScale(0.4)
    pipeline.resolutionScale = 0.85
    expect(made.copy!.getResolutionScale()).toBe(0.4)
    pipeline.dispose()
  })

  it('leaves a texture handed to FXAA at a scale its pass gave it', () => {
    const earth = new Earth()
    const handed = rtt(vec4(0.5), null, null, { resolutionScale: 0.5, depthBuffer: false })

    earth.renderPasses.register({ name: 'handed', stage: 'display', build: () => handed as unknown as Node })
    const pipeline = new EarthRenderPipeline(earth, { atmosphere: fakeAtmosphere().atmosphere, resolutionScale: 0.7 })

    pipeline.attach(fakeRenderPipeline(), fakeScenePass(vec4(0.5) as never, float(0) as never), createCamera())
    expect(handed.getResolutionScale()).toBe(0.5)
    pipeline.dispose()
  })
})
