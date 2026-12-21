import { float, rtt, screenUV, sin, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Earth } from '../src/core/Earth.js'
import { EarthRenderPipeline } from '../src/core/EarthRenderPipeline.js'
import { PLUGIN_API_VERSION } from '../src/plugins/plugin.js'
import { generateFragmentShader } from './helpers/generateFragmentShader.js'
import { createCamera, fakeAtmosphere, fakeRenderPipeline, fakeScenePass, passOutput, recordingPass } from './helpers/renderPassesHelpers.js'

afterEach(() => vi.restoreAllMocks())

describe('EarthRenderPipeline, plain output and stage order', () => {
  it('outputs the scene colour as it is with no passes and no atmosphere', () => {
    const camera = createCamera()

    const earth = new Earth()
    const color = vec4(0.5) as unknown as Node
    const { outputNode, outputColorTransform } = new EarthRenderPipeline(earth).buildOutput({ color, depth: float(0) as never, camera })

    expect(outputNode).toBe(color)
    expect(outputColorTransform).toBe(true)
  })

  it('runs the stages in order: scene, the atmosphere, radiance, then display after the output transform', () => {
    const camera = createCamera()

    const earth = new Earth()
    const log: Array<{ name: string; input: Node }> = []
    const display = recordingPass('vignette', 'display', log)
    const radianceLate = recordingPass('radiance-late', 'radiance', log, 5)
    const radianceEarly = recordingPass('radiance-early', 'radiance', log, -1)
    const scene = recordingPass('outline', 'scene', log)

    for (const pass of [display, radianceLate, radianceEarly, scene]) earth.renderPasses.register(pass)

    const { atmosphere, createAerialPerspective, output: hazed } = fakeAtmosphere()
    const color = vec4(0.5) as unknown as Node
    const depth = float(0) as unknown as Node
    const pipeline = new EarthRenderPipeline(earth, { atmosphere, antialiasing: 'none' })
    const result = pipeline.buildOutput({ color, depth, camera })

    expect(log.map(entry => entry.name)).toEqual(['outline', 'radiance-early', 'radiance-late', 'vignette'])
    expect(log[0]!.input).toBe(color)
    expect(passOutput((createAerialPerspective.mock.calls[0] as unknown as [Node])[0])).toBe(scene.output)
    expect(log[1]!.input).toBe(hazed)
    expect(passOutput(log[2]!.input)).toBe(radianceEarly.output)
    expect(log[3]!.input).not.toBe(radianceLate.output) // wrapped in the output transform
    expect(passOutput(result.outputNode)).toBe(display.output)
    expect(result.outputColorTransform).toBe(false)
    expect(pipeline.inspect().map(entry => `${entry.stage}:${entry.name}`)).toEqual([
      'scene:outline',
      'radiance:radiance-early',
      'radiance:radiance-late',
      'display:vignette',
    ])
  })
})

describe('EarthRenderPipeline, the colour behind a pass', () => {
  /** How many times the final shader evaluates the colour the passes start from, told by a constant in it. */
  const evaluations = (...definitions: Parameters<Earth['renderPasses']['register']>[0][]): number => {
    const earth = new Earth()

    for (const definition of definitions) earth.renderPasses.register(definition)

    const color = vec4(sin(screenUV.x.mul(0.1234)))
    const { outputNode } = new EarthRenderPipeline(earth).buildOutput({ color: color as never, depth: float(0) as never, camera: createCamera() })

    return generateFragmentShader(outputNode).split('0.1234').length - 1
  }

  it('is written once whatever the number of passes that draw over it, so the shader does not double with every pass', () => {
    const passes = ['tint', 'grade', 'vignette', 'grain'].map((name, order) => ({
      name,
      order,
      stage: 'radiance' as const,
      build: ({ color }: { color: Node }) => (color as Node<'vec4'>).mul(0.5) as unknown as Node,
    }))

    expect(evaluations(...passes)).toBe(1)
  })

  it('is written only in the branch of a removed pass when the pass reads its own texture of it, so it is not drawn twice a pixel', () => {
    const owningCopy: Parameters<Earth['renderPasses']['register']>[0] = {
      name: 'blur',
      stage: 'radiance',
      build: ({ color, disposeOnRebuild }) => {
        const copy = rtt(color)

        disposeOnRebuild(copy as never)

        return copy.mul(0.5) as unknown as Node
      },
    }
    const earth = new Earth()

    earth.renderPasses.register(owningCopy)
    const { outputNode } = new EarthRenderPipeline(earth).buildOutput({
      color: vec4(sin(screenUV.x.mul(0.1234))) as never,
      depth: float(0) as never,
      camera: createCamera(),
    })

    expect(generateFragmentShader(outputNode)).toMatch(/\} else \{[^}]*0\.1234/)
    expect(evaluations(owningCopy)).toBe(1)
  })
})

describe('EarthRenderPipeline, dithering and FXAA', () => {
  it('dithers after the output transform and before the display passes, only while an atmosphere is composited', () => {
    const camera = createCamera()

    const earth = new Earth()
    const color = vec4(0.5) as unknown as Node
    const depth = float(0) as unknown as Node
    const { atmosphere, output: hazed } = fakeAtmosphere()

    const dithered = new EarthRenderPipeline(earth, { atmosphere, antialiasing: 'none' }).buildOutput({ color, depth, camera })

    expect(dithered.outputNode).not.toBe(hazed)
    expect(dithered.outputColorTransform).toBe(false)

    const plain = new EarthRenderPipeline(earth, { atmosphere, antialiasing: 'none', dithering: false }).buildOutput({ color, depth, camera })

    expect(plain.outputNode).toBe(hazed)
    expect(plain.outputColorTransform).toBe(true)

    expect(new EarthRenderPipeline(earth, { antialiasing: 'none' }).buildOutput({ color, depth, camera }).outputNode).toBe(color)

    const log: Array<{ name: string; input: Node }> = []

    earth.renderPasses.register(recordingPass('vignette', 'display', log))
    const withDisplayPass = new EarthRenderPipeline(earth, { atmosphere, antialiasing: 'none' })

    withDisplayPass.buildOutput({ color, depth, camera })
    const withoutDithering = new EarthRenderPipeline(earth, { atmosphere, antialiasing: 'none', dithering: false })

    withoutDithering.buildOutput({ color, depth, camera })
    // The display pass reads the dithered colour, not the output transform itself.
    expect(log).toHaveLength(2)
    expect((log[1]!.input as Node & { isRenderOutputNode?: boolean }).isRenderOutputNode).toBe(true)
    expect((log[0]!.input as Node & { isRenderOutputNode?: boolean }).isRenderOutputNode).toBeUndefined()
  })

  it('runs the built-in FXAA last in display, only while an atmosphere is composited', () => {
    const camera = createCamera()

    const earth = new Earth()

    earth.renderPasses.register({ name: 'grade', stage: 'display', order: Number.MAX_SAFE_INTEGER, build: ({ color }) => color })
    const withoutAtmosphere = new EarthRenderPipeline(earth)

    withoutAtmosphere.buildOutput({ color: vec4(0.5) as never, depth: float(0) as never, camera })
    expect(withoutAtmosphere.inspect().map(entry => entry.name)).toEqual(['grade'])

    const pipeline = new EarthRenderPipeline(earth, { atmosphere: fakeAtmosphere().atmosphere })

    pipeline.buildOutput({ color: vec4(0.5) as never, depth: float(0) as never, camera })
    expect(pipeline.inspect().map(entry => [entry.name, entry.timing])).toEqual([
      ['grade', 'fused'],
      ['fxaa', 'unavailable'], // it owns an 8-bit target
    ])
    expect(earth.inspect().renderPasses.map(entry => [entry.name, entry.active])).toEqual([
      ['grade', true],
      ['fxaa', true],
    ])
  })
})

describe('EarthRenderPipeline, failing builds', () => {
  it('skips a pass whose build throws, reporting it with the fix', () => {
    const camera = createCamera()

    const earth = new Earth()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    earth.renderPasses.register({
      name: 'broken',
      stage: 'scene',
      build: () => {
        throw new Error('no texture')
      },
    })
    earth.renderPasses.register({ name: 'empty', stage: 'scene', build: () => undefined as never })
    const color = vec4(0.5) as unknown as Node
    const pipeline = new EarthRenderPipeline(earth)

    expect(pipeline.buildOutput({ color, depth: float(0) as never, camera }).outputNode).toBe(color)
    expect(pipeline.inspect()).toEqual([
      { name: 'broken', stage: 'scene', order: 0, active: false, timing: 'fused', error: 'no texture' },
      { name: 'empty', stage: 'scene', order: 0, active: false, timing: 'fused', error: "build must return a node (the stage's new colour)" },
    ])
    expect(error.mock.calls[0]![0]).toMatch(/Render pass "broken" failed to build and is skipped: no texture\. Fix its build function\./)
  })

  it('frees what a build created on the next build, and reports such passes as unavailable', () => {
    const camera = createCamera()

    const earth = new Earth()
    const resources: Array<{ dispose: () => void }> = []

    earth.renderPasses.register({
      name: 'bloom',
      stage: 'radiance',
      build: ({ color, disposeOnRebuild }) => {
        const resource = { dispose: vi.fn() }

        resources.push(resource)
        disposeOnRebuild(resource)

        return color
      },
    })
    const pipeline = new EarthRenderPipeline(earth)
    const inputs = { color: vec4(0.5) as never, depth: float(0) as never, camera }

    pipeline.buildOutput(inputs)
    expect(pipeline.inspect()[0]!.timing).toBe('unavailable')
    expect(resources[0]!.dispose).not.toHaveBeenCalled()
    // The same inputs: the build is reused, its resource kept.
    pipeline.buildOutput(inputs)
    expect(resources).toHaveLength(1)
    expect(pipeline.inspect()[0]!.timing).toBe('unavailable')
    // New inputs: built again, the first build's resource freed.
    pipeline.buildOutput({ ...inputs, color: vec4(0.25) as never })
    expect(resources[0]!.dispose).toHaveBeenCalledTimes(1)
    expect(resources[1]!.dispose).not.toHaveBeenCalled()
    pipeline.dispose()
    expect(resources[1]!.dispose).toHaveBeenCalledTimes(1)
  })
})

describe('EarthRenderPipeline, partial rebuilds', () => {
  it('rebuilds only the passes after one added or removed, keeping those before with what they own', () => {
    const camera = createCamera()

    const earth = new Earth()
    const owned = { dispose: vi.fn() }
    const clouds = vi.fn(({ color, disposeOnRebuild }: { color: Node; disposeOnRebuild: (resource: { dispose(): void }) => void }) => {
      disposeOnRebuild(owned)

      return vec4(color as never).mul(0.5) as unknown as Node
    })
    const bloom = vi.fn(({ color }: { color: Node }) => vec4(color as never).add(0.1) as unknown as Node)

    earth.renderPasses.register({ name: 'clouds', stage: 'radiance', order: -100, build: clouds })
    earth.renderPasses.register({ name: 'bloom', stage: 'radiance', build: bloom })
    const pipeline = new EarthRenderPipeline(earth, { atmosphere: fakeAtmosphere().atmosphere })
    const inputs = { color: vec4(0.5) as never, depth: float(0) as never, camera }
    const first = pipeline.buildOutput(inputs).outputNode
    const rain = vi.fn(({ color }: { color: Node }) => vec4(color as never).add(0.2) as unknown as Node)
    const removeRain = earth.renderPasses.register({ name: 'rain', stage: 'radiance', order: -50, build: rain })
    const second = pipeline.buildOutput(inputs).outputNode

    expect(second).not.toBe(first)
    expect(clouds).toHaveBeenCalledTimes(1)
    expect(rain).toHaveBeenCalledTimes(1)
    expect(bloom).toHaveBeenCalledTimes(2)
    removeRain()
    pipeline.buildOutput(inputs)
    expect(clouds).toHaveBeenCalledTimes(1)
    expect(bloom).toHaveBeenCalledTimes(3)
    expect(owned.dispose).not.toHaveBeenCalled()
    pipeline.dispose()
    expect(owned.dispose).toHaveBeenCalledTimes(1)
  })

  it('keeps a resource a pass hands back again on the next build', () => {
    const camera = createCamera()

    const earth = new Earth()
    const kept = { dispose: vi.fn() }

    earth.renderPasses.register({
      name: 'cached',
      stage: 'radiance',
      build: ({ color, disposeOnRebuild }) => {
        disposeOnRebuild(kept)

        return color
      },
    })
    const pipeline = new EarthRenderPipeline(earth)
    const inputs = { color: vec4(0.5) as never, depth: float(0) as never, camera }

    pipeline.buildOutput(inputs)
    pipeline.buildOutput(inputs)
    expect(kept.dispose).not.toHaveBeenCalled()
    pipeline.dispose()
    expect(kept.dispose).toHaveBeenCalledTimes(1)
  })
})

describe('EarthRenderPipeline, rebuilds when passes change', () => {
  it('rebuilds an attached pipeline once when passes change, never per frame, and stops when detached', async () => {
    const camera = createCamera()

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

describe('EarthRenderPipeline, the output while a composite compiles', () => {
  it('keeps the output shown while a new composite compiles, for a pass added, registered again or removed', async () => {
    const camera = createCamera()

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

describe('EarthRenderPipeline, plugin passes', () => {
  it('takes plugin passes, removed with the plugin', async () => {
    const camera = createCamera()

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
