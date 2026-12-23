import { Mesh, NoBlending, Scene, type RenderTarget, type Vector2 } from 'three'
import { float, vec4 } from 'three/tsl'
import type { Node, NodeFrame, PassNode } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Earth } from '../src/core/Earth.js'
import { EarthRenderPipeline } from '../src/core/EarthRenderPipeline.js'
import {
  TRANSLUCENT_LAYER,
  TRANSLUCENT_RENDER_PASS_NAME,
  TranslucentCompositeNode,
  TranslucentPassNode,
  getTranslucentOnScreen,
} from '../src/core/TranslucentPass.js'
import { RenderPassRegistry } from '../src/plugins/renderPasses.js'
import { createCamera, fakeRenderPipeline, fakeScenePass, passOutput } from './helpers/renderPassesHelpers.js'

afterEach(() => vi.restoreAllMocks())

describe('RenderPassRegistry', () => {
  it('rejects invalid definitions and taken names, stating the fix', () => {
    const registry = new RenderPassRegistry()

    expect(() => registry.register({ name: '', stage: 'scene', build: () => float(0) as never })).toThrow(/non-empty `name`/)
    expect(() => registry.register({ name: 'x', stage: 'tone' as never, build: () => float(0) as never })).toThrow(/'scene', 'radiance' or 'display'/)
    expect(() => registry.register({ name: 'x', stage: 'scene' } as never)).toThrow(/`build` must be a function/)
    expect(() => registry.register({ name: 'x', stage: 'scene', order: Infinity, build: ({ color }) => color })).toThrow(/`order` must be a finite number/)
    expect(() => registry.register({ name: 'x', stage: 'scene', order: '2' as never, build: ({ color }) => color })).toThrow(/`order` must be a finite number/)
    registry.register({ name: 'bloom', stage: 'radiance', build: ({ color }) => color })
    expect(() => registry.register({ name: 'bloom', stage: 'display', build: ({ color }) => color })).toThrow(/already registered/)
  })

  it('notifies on changes and removes once', () => {
    const registry = new RenderPassRegistry()
    const listener = vi.fn()

    registry.subscribe(listener)
    const remove = registry.register({ name: 'a', stage: 'scene', build: ({ color }) => color })

    expect(registry.has('a')).toBe(true)
    remove()
    remove()
    expect(registry.size).toBe(0)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('reports registered passes no pipeline built as inactive', () => {
    const earth = new Earth()

    earth.renderPasses.register({ name: 'grade', stage: 'display', order: 2, build: ({ color }) => color })
    expect(earth.inspect().renderPasses).toEqual([{ name: 'grade', stage: 'display', order: 2, active: false, timing: 'fused' }])
  })
})

describe('translucent pass, holds and the scene pass', () => {
  it('stays registered while anyone holds it, first in radiance', () => {
    const registry = new RenderPassRegistry()
    const releaseFirst = registry.retainTranslucentPass()
    const releaseSecond = registry.retainTranslucentPass()

    expect(registry.get(TRANSLUCENT_RENDER_PASS_NAME)?.stage).toBe('radiance')
    releaseFirst()
    releaseFirst()
    expect(registry.has(TRANSLUCENT_RENDER_PASS_NAME)).toBe(true)
    releaseSecond()
    expect(registry.has(TRANSLUCENT_RENDER_PASS_NAME)).toBe(false)
  })

  it('keeps no hold when the name is taken, and reports whether a pipeline built it', () => {
    const registry = new RenderPassRegistry()
    const removeOther = registry.register({ name: TRANSLUCENT_RENDER_PASS_NAME, stage: 'scene', build: ({ color }) => color })

    expect(() => registry.retainTranslucentPass()).toThrow(/already registered/)
    removeOther()
    registry.retainTranslucentPass()
    expect(registry.has(TRANSLUCENT_RENDER_PASS_NAME)).toBe(true)
    expect(registry.isBuilt(TRANSLUCENT_RENDER_PASS_NAME)).toBe(false)
    const pipeline = {}

    registry.setBuildReport(pipeline, [{ name: TRANSLUCENT_RENDER_PASS_NAME, stage: 'radiance', order: 0, active: true, timing: 'fused' }])
    expect(registry.isBuilt(TRANSLUCENT_RENDER_PASS_NAME)).toBe(true)
    registry.setBuildReport(pipeline, null)
    expect(registry.isBuilt(TRANSLUCENT_RENDER_PASS_NAME)).toBe(false)
  })

  it("draws the scene pass's scene again on its own layer, and is skipped without a scene", () => {
    const camera = createCamera()

    const earth = new Earth()

    earth.renderPasses.retainTranslucentPass()
    const color = vec4(0, 0, 0, 1) as unknown as Node
    const depth = float(1) as unknown as Node
    const scene = new Scene()
    const pipeline = new EarthRenderPipeline(earth)
    const scenePass = { ...fakeScenePass(color, depth), scene } as unknown as PassNode
    const renderPipeline = fakeRenderPipeline()

    pipeline.attach(renderPipeline, scenePass, camera)
    const output = passOutput(renderPipeline.outputNode as unknown as Node) as unknown as TranslucentCompositeNode

    expect(output).toBeInstanceOf(TranslucentCompositeNode)
    expect(output.colorNode).toBe(color)
    expect(pipeline.inspect()).toEqual([expect.objectContaining({ name: TRANSLUCENT_RENDER_PASS_NAME, active: true })])

    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { outputNode } = pipeline.buildOutput({ color, depth, camera })

    expect(outputNode).toBe(color)
    expect(pipeline.inspect()[0]).toMatchObject({ active: false, error: expect.stringContaining('attach(renderPipeline, scenePass, camera)') as string })
    pipeline.dispose()
  })
})

describe('translucent pass, what it drew', () => {
  it('is there for the passes after it while the pass is built, and gone once an output is built without it', () => {
    const earth = new Earth()
    const color = vec4(0, 0, 0, 1) as unknown as Node
    const depth = float(1) as unknown as Node
    const pipeline = new EarthRenderPipeline(earth)
    const inputs = { color, depth, camera: createCamera(), scene: new Scene() }
    const release = earth.renderPasses.retainTranslucentPass()

    pipeline.buildOutput(inputs)
    const drawn = getTranslucentOnScreen(depth)

    expect(drawn).not.toBeNull()
    pipeline.buildOutput(inputs)
    expect(getTranslucentOnScreen(depth)).toBe(drawn)
    release()
    pipeline.buildOutput(inputs)
    expect(getTranslucentOnScreen(depth)).toBeNull()
    pipeline.dispose()
  })
})

describe('translucent pass, the translucent layer', () => {
  it('renders only the translucent layer', () => {
    const camera = createCamera()

    const pass = new TranslucentPassNode(new Scene(), camera)

    expect(pass.getLayers()?.mask).toBe(1 << TRANSLUCENT_LAYER)
    const mesh = new Mesh()

    mesh.layers.set(TRANSLUCENT_LAYER)
    expect(mesh.layers.test(camera.layers)).toBe(false)
    pass.dispose()
  })

  it('draws the colour, then the depth alone in a target of its own', () => {
    const scene = new Scene()
    const mesh = new Mesh()

    mesh.layers.set(TRANSLUCENT_LAYER)
    scene.add(mesh)
    const pass = new TranslucentPassNode(scene, createCamera())
    const colorTarget = pass.renderTarget
    let target: RenderTarget | null = null
    const drawn: Array<{ target: RenderTarget | null; material: string | undefined; blending: number | undefined; clears: boolean }> = []
    const renderer = {
      autoClear: true,
      getOutputRenderTarget: () => null,
      getDrawingBufferSize: (size: Vector2) => size.set(8, 6),
      getRenderTarget: () => target,
      setRenderTarget: (next: RenderTarget | null) => void (target = next),
      getMRT: () => null,
      setMRT: () => {},
      getClearColor: () => {},
      getClearAlpha: () => 1,
      setClearColor: () => {},
      render: () => void drawn.push({ target, material: scene.overrideMaterial?.name, blending: scene.overrideMaterial?.blending, clears: renderer.autoClear }),
    }

    pass.updateBefore({ renderer } as unknown as NodeFrame)
    const depthTarget = drawn[1]?.target

    expect(drawn).toEqual([
      { target: colorTarget, material: undefined, blending: undefined, clears: true },
      { target: depthTarget, material: 'TranslucentDepthOnly', blending: NoBlending, clears: true },
    ])
    expect(depthTarget).not.toBe(colorTarget)
    expect([depthTarget?.width, depthTarget?.height, depthTarget?.samples]).toEqual([8, 6, 0])
    expect(pass.getTexture('depth')).toBe(depthTarget?.depthTexture)
    expect(pass.renderTarget).toBe(colorTarget)
    pass.dispose()
  })
})
