import { Earth } from '@earthkit/globe'
import { EarthRenderPipeline } from '@earthkit/globe/rendering'
import { type RenderPassInputs } from '@earthkit/globe/plugin'
import { PerspectiveCamera } from 'three'
import { float, vec4 } from 'three/tsl'
import type { Node, PassNode, RenderPipeline } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import { Bloom, ColorGrading, ScreenEffect, Vignette, type ScreenEffectOptions } from '../src/index.js'

class Tint extends ScreenEffect {
  readonly build = vi.fn(({ color }: RenderPassInputs): Node => vec4(color.rgb.mul(0.5), color.a) as unknown as Node)
  constructor(options: ScreenEffectOptions = {}) {
    super({ name: 'tint', stage: 'radiance', order: 5 }, options)
  }
}

const attachedPipeline = (earth: Earth) => {
  const renderPipeline = { renderer: {}, outputNode: null, outputColorTransform: true, needsUpdate: false } as unknown as RenderPipeline
  const color = vec4(1, 1, 1, 1) as unknown as Node
  const scenePass = { getTextureNode: (name: string) => (name === 'output' ? color : float(0.5)) } as unknown as PassNode
  const pipeline = new EarthRenderPipeline(earth)

  pipeline.attach(renderPipeline, scenePass, new PerspectiveCamera())

  return pipeline
}

describe('ScreenEffect', () => {
  it('registers its pass while installed and active, in its stage and order', () => {
    const earth = new Earth()
    const tint = new Tint()

    earth.addPlugin(tint)
    expect(earth.renderPasses.get('tint')).toMatchObject({ name: 'tint', stage: 'radiance', order: 5 })
    expect(tint.inspect()).toEqual({ stage: 'radiance', order: 5, active: true, registered: true, drawing: true })
    earth.removePlugin(tint)
    expect(earth.renderPasses.has('tint')).toBe(false)
    expect(tint.inspect().registered).toBe(false)
  })

  it('removes its pass when inactive and registers it again when active', () => {
    const earth = new Earth()
    const tint = new Tint({ active: false })

    earth.addPlugin(tint)
    expect(earth.renderPasses.has('tint')).toBe(false)
    tint.active = true
    expect(earth.renderPasses.has('tint')).toBe(true)
    tint.active = false
    expect(earth.renderPasses.has('tint')).toBe(false)
  })

  it('takes a name and an order from its options, so two of one effect can run together', () => {
    const earth = new Earth()

    earth.addPlugin(new Tint())
    earth.addPlugin(new Tint({ name: 'second-tint', order: -1 }))
    expect(earth.renderPasses.get('second-tint')?.order).toBe(-1)
  })

  it('leaves no context behind when its pass cannot register', () => {
    const earth = new Earth()

    earth.renderPasses.register({ name: 'tint', stage: 'display', build: ({ color }) => color })
    const tint = new Tint()

    expect(() => earth.addPlugin(tint)).toThrow(/already registered/)
    tint.active = false
    expect(() => (tint.active = true)).not.toThrow()
    expect(tint.inspect().registered).toBe(false)
  })

  it('builds into the pipeline when the pipeline rebuilds', () => {
    const earth = new Earth()
    const tint = new Tint()

    earth.addPlugin(tint)
    const pipeline = attachedPipeline(earth)

    expect(tint.build).toHaveBeenCalledTimes(1)
    expect(pipeline.inspect()).toContainEqual(expect.objectContaining({ name: 'tint', active: true }))
    pipeline.dispose()
  })
})

describe('ready-made effects', () => {
  it('register in their stages under their names', () => {
    const earth = new Earth()

    earth.addPlugin(new Bloom())
    earth.addPlugin(new ColorGrading({ contrast: 1.05 }))
    earth.addPlugin(new Vignette())
    expect(earth.renderPasses.get('bloom')?.stage).toBe('radiance')
    expect(earth.renderPasses.get('color-grading')?.stage).toBe('display')
    expect(earth.renderPasses.get('vignette')?.stage).toBe('display')
  })

  it('change settings through uniforms, leaving the others', () => {
    const vignette = new Vignette({ strength: 0.2 })

    vignette.setSettings({ start: 0.5 })
    expect(vignette.strength.value).toBe(0.2)
    expect(vignette.start.value).toBe(0.5)
    const grading = new ColorGrading()

    grading.setSettings({ saturation: 1.2 })
    expect([grading.brightness.value, grading.power.value, grading.contrast.value, grading.saturation.value]).toEqual([1, 1, 1, 1.2])
    const bloom = new Bloom()

    bloom.setSettings({ threshold: 2 })
    expect([bloom.strength.value, bloom.radius.value, bloom.threshold.value]).toEqual([0.3, 0.4, 2])
  })
})

describe('ready-made effects, feedback and nodes', () => {
  it('asks for a frame when its settings change, so an on-demand loop shows them', () => {
    const earth = new Earth()
    const requestFrame = vi.spyOn(earth, 'requestFrame')
    const vignette = new Vignette()
    const grading = new ColorGrading()
    const bloom = new Bloom()

    for (const effect of [vignette, grading, bloom]) earth.addPlugin(effect)

    requestFrame.mockClear()
    vignette.setSettings({ start: 0.5 })
    grading.setSettings({ saturation: 1.2 })
    bloom.setSettings({ threshold: 2 })
    expect(requestFrame).toHaveBeenCalledTimes(3)
    // Not installed: nothing to ask, and no error.
    expect(() => new Bloom().setSettings({ strength: 1 })).not.toThrow()
  })

  it('build the bloom with its own targets, freed when the pipeline rebuilds without it', async () => {
    const earth = new Earth()
    const bloom = new Bloom()

    earth.addPlugin(bloom)
    const pipeline = attachedPipeline(earth)

    expect(pipeline.inspect()).toContainEqual(expect.objectContaining({ name: 'bloom', stage: 'radiance', active: true, timing: 'unavailable' }))
    const resources = (pipeline as unknown as { shown: { resources: Array<{ dispose(): void }> } }).shown.resources

    expect(resources.length).toBe(2)
    const disposals = resources.map(resource => vi.spyOn(resource, 'dispose'))

    bloom.active = false
    await Promise.resolve()
    for (const disposal of disposals) expect(disposal).toHaveBeenCalled()

    pipeline.dispose()
  })

  it('build pure nodes for grading and the vignette', () => {
    const earth = new Earth()

    earth.addPlugin(new ColorGrading({ contrast: 1.1 }))
    earth.addPlugin(new Vignette())
    const pipeline = attachedPipeline(earth)
    const report = pipeline.inspect()

    expect(report.filter(entry => entry.stage === 'display').map(entry => [entry.name, entry.active, entry.timing])).toEqual([
      ['color-grading', true, 'fused'],
      ['vignette', true, 'fused'],
    ])
    pipeline.dispose()
  })
})

describe('ready-made effects, bloom and grading passes', () => {
  it('drops the Bloom and Vignette passes at a strength of 0 and registers them again above it', () => {
    const earth = new Earth()
    const bloom = new Bloom({ strength: 0 })
    const vignette = new Vignette({ strength: 0 })

    earth.addPlugin(bloom)
    earth.addPlugin(vignette)
    expect(earth.renderPasses.has('bloom')).toBe(false)
    expect(earth.renderPasses.has('vignette')).toBe(false)
    bloom.setSettings({ strength: 0.3 })
    vignette.setSettings({ strength: 0.3 })
    expect(earth.renderPasses.has('bloom')).toBe(true)
    expect(earth.renderPasses.has('vignette')).toBe(true)
    bloom.setSettings({ strength: 0 })
    vignette.setSettings({ strength: 0 })
    expect(earth.renderPasses.has('bloom')).toBe(false)
    expect(earth.renderPasses.has('vignette')).toBe(false)
    bloom.setSettings({ strength: -0.3 })
    vignette.setSettings({ strength: -0.3 })
    expect(earth.renderPasses.has('bloom')).toBe(true)
    expect(earth.renderPasses.has('vignette')).toBe(true)
    bloom.setSettings({ strength: NaN })
    vignette.setSettings({ strength: NaN })
    expect(earth.renderPasses.has('bloom')).toBe(false)
    expect(earth.renderPasses.has('vignette')).toBe(false)
    bloom.active = false
    bloom.setSettings({ strength: 1 })
    expect(earth.renderPasses.has('bloom')).toBe(false)
  })

  it('drops the ColorGrading pass at its identity settings and registers it again away from them', () => {
    const earth = new Earth()
    const grading = new ColorGrading()

    earth.addPlugin(grading)
    expect(earth.renderPasses.has('color-grading')).toBe(false)
    grading.setSettings({ saturation: 1.1 })
    expect(earth.renderPasses.has('color-grading')).toBe(true)
    grading.setSettings({ saturation: 1, contrast: 0.9 })
    expect(earth.renderPasses.has('color-grading')).toBe(true)
    grading.setSettings({ contrast: 1 })
    expect(earth.renderPasses.has('color-grading')).toBe(false)
    grading.setSettings({ brightness: 1.2 })
    expect(earth.renderPasses.has('color-grading')).toBe(true)
    grading.setSettings({ brightness: 1, power: 1.15 })
    expect(earth.renderPasses.has('color-grading')).toBe(true)
    grading.setSettings({ power: 1 })
    expect(earth.renderPasses.has('color-grading')).toBe(false)
  })
})
