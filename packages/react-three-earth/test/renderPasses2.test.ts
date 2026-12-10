import { createStore } from '../src/core/store.js'
import { Mesh, PerspectiveCamera, Scene } from 'three'
import { float, vec4 } from 'three/tsl'
import type { Node, PassNode, RenderPipeline } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Atmosphere } from '../src/core/Atmosphere.js'
import { Earth } from '../src/core/Earth.js'
import { EarthRenderPipeline } from '../src/core/EarthRenderPipeline.js'
import { PLUGIN_API_VERSION } from '../src/plugins/plugin.js'
import { RenderPassRegistry, type RenderPassDefinition } from '../src/plugins/renderPasses.js'
import { TRANSLUCENT_LAYER, TRANSLUCENT_RENDER_PASS_NAME, TranslucentCompositeNode, TranslucentPassNode } from '../src/core/TranslucentPass.js'
import { camera, passOutput, fakeRenderPipeline, fakeScenePass, fakeAtmosphere } from './helpers/renderPassesHelpers.js'

afterEach(() => vi.restoreAllMocks())

describe('EarthRenderPipeline (5 of 7)', () => {
  it('rebuilds an attached pipeline once when passes change, never per frame, and stops when detached', async () => {
    const earth = new Earth()
    const frameRequests = vi.fn()

    earth.addEventListener('framerequest', frameRequests)
    const renderPipeline = fakeRenderPipeline()
    const color = vec4(0.5) as unknown as Node
    const pipeline = new EarthRenderPipeline(earth)

    pipeline.attach(renderPipeline, fakeScenePass(color, float(0) as never), camera)
    expect(renderPipeline.outputNode).toBe(color)
    expect(renderPipeline.needsUpdate).toBe(true)
    renderPipeline.needsUpdate = false

    const builds = vi.fn(({ color }: { color: Node }) => color)
    const first = earth.renderPasses.register({ name: 'a', stage: 'scene', build: builds })

    earth.renderPasses.register({ name: 'b', stage: 'display', build: builds })
    expect(builds).not.toHaveBeenCalled() // coalesced to the end of the task
    await Promise.resolve()
    expect(builds).toHaveBeenCalledTimes(2) // one rebuild, both passes
    expect(renderPipeline.needsUpdate).toBe(true)
    expect(renderPipeline.outputColorTransform).toBe(false)
    expect(frameRequests).toHaveBeenCalled()

    pipeline.atmosphere = fakeAtmosphere().atmosphere
    pipeline.antialiasing = 'none'
    await Promise.resolve()
    expect(builds).toHaveBeenCalledTimes(4) // both read the new atmosphere

    // A direct rebuild while one is queued builds once; FXAA runs after both passes, whose inputs did not change.
    pipeline.antialiasing = 'fxaa'
    pipeline.rebuild()
    expect(renderPipeline.outputNode).not.toBe(color)
    await Promise.resolve()
    expect(builds).toHaveBeenCalledTimes(4)
    pipeline.antialiasing = 'none'
    await Promise.resolve()
    expect(builds).toHaveBeenCalledTimes(4)

    // A pass registered again builds again.
    first()
    earth.renderPasses.register({ name: 'a', stage: 'scene', build: builds })
    await Promise.resolve()
    expect(builds).toHaveBeenCalledTimes(5) // 'a' only: it hands 'b' the same colour, so 'b' is kept

    pipeline.detach()
    await Promise.resolve()
    expect(builds).toHaveBeenCalledTimes(5)
    expect(earth.inspect().renderPasses.every(entry => !entry.active)).toBe(true)
  })
})

describe('EarthRenderPipeline (6 of 7)', () => {
  it('keeps the output shown while a new composite compiles, for a pass added, registered again or removed', async () => {
    vi.useFakeTimers()
    try {
      const earth = new Earth()
      const renderPipeline = fakeRenderPipeline()
      const color = vec4(0.5) as unknown as Node
      const pipeline = new EarthRenderPipeline(earth, { atmosphere: fakeAtmosphere().atmosphere })

      pipeline.attach(renderPipeline, fakeScenePass(color, float(0) as never), camera)
      // First build: shown at once (the sky from the first frame).
      expect(earth.inspect().shadersCompiling).toBe(0)
      const shown = renderPipeline.outputNode

      // A new pass: the output shown stays, untouched, until the new one is ready.
      renderPipeline.needsUpdate = false
      const remove = earth.renderPasses.register({ name: 'grade', stage: 'radiance', build: ({ color }) => color.mul(0.5) as unknown as Node })

      await Promise.resolve()
      expect(renderPipeline.outputNode).toBe(shown)
      expect(renderPipeline.needsUpdate).toBe(false)
      expect(earth.inspect().shadersCompiling).toBe(1)
      vi.advanceTimersByTime(10_000)
      const withPass = renderPipeline.outputNode

      expect(withPass).not.toBe(shown)
      expect(earth.inspect().shadersCompiling).toBe(0)

      // The same pass registered again (a setting that changes its shader): in the background too.
      remove()
      const again = earth.renderPasses.register({ name: 'grade', stage: 'radiance', build: ({ color }) => color.mul(0.25) as unknown as Node })

      await Promise.resolve()
      expect(renderPipeline.outputNode).toBe(withPass)
      expect(earth.inspect().shadersCompiling).toBe(1)
      vi.advanceTimersByTime(10_000)
      const regraded = renderPipeline.outputNode

      expect(regraded).not.toBe(withPass)

      // Removing it: in the background too, the output shown skipping the removed pass until the new one is ready.
      const registration = earth.renderPasses.entries().find(entry => entry.definition.name === 'grade')!
      const presence = (pipeline as unknown as { passPresence: WeakMap<object, { value: number }> }).passPresence.get(registration)!

      expect(presence.value).toBe(1)
      again()
      await Promise.resolve()
      expect(renderPipeline.outputNode).toBe(regraded)
      expect(presence.value).toBe(0)
      expect(earth.inspect().shadersCompiling).toBe(1)
      vi.advanceTimersByTime(10_000)
      expect(renderPipeline.outputNode).not.toBe(regraded)
      expect(earth.inspect().shadersCompiling).toBe(0)
      pipeline.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('EarthRenderPipeline (7 of 7)', () => {
  it('takes plugin passes, removed with the plugin', async () => {
    const earth = new Earth()
    const renderPipeline = fakeRenderPipeline()
    const color = vec4(0.5) as unknown as Node
    const graded = vec4(0.25) as unknown as Node

    new EarthRenderPipeline(earth).attach(renderPipeline, fakeScenePass(color, float(0) as never), camera)
    const plugin = {
      name: 'grading',
      apiVersion: PLUGIN_API_VERSION,
      install: (context: import('../src/plugins/plugin.js').PluginContext) =>
        void context.registerRenderPass({ name: 'grade', stage: 'radiance', build: () => graded }),
    }

    earth.addPlugin(plugin)
    await Promise.resolve()
    expect(passOutput(renderPipeline.outputNode as unknown as Node)).toBe(graded)
    earth.removePlugin(plugin)
    await Promise.resolve()
    expect(renderPipeline.outputNode).toBe(color)
    expect(earth.renderPasses.size).toBe(0)
  })
})
