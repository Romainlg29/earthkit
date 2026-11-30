import { DirectionalLight, PerspectiveCamera } from 'three'
import { float, vec3 } from 'three/tsl'
import type { Node, WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import type { Atmosphere } from '../src/core/Atmosphere.js'
import { Earth } from '../src/core/Earth.js'
import { PLUGIN_API_VERSION, type PluginContext } from '../src/plugins/plugin.js'
import { SunShadowRegistry, type SunShadowDefinition, type SunShadowInputs } from '../src/plugins/sunShadows.js'

const half: SunShadowDefinition = { name: 'half', transmittance: () => float(0.5) as unknown as Node<'float'> }

const inputs: SunShadowInputs = {
  positionKilometers: vec3(6378, 0, 0) as unknown as Node<'vec3'>,
  lightDirection: vec3(1, 0, 0) as unknown as Node<'vec3'>,
  pixelSizeKilometers: float(0.01) as unknown as Node<'float'>,
}

/** An atmosphere stand-in: `setAtmosphere` only adds its light and hands it the registry. */
function fakeAtmosphere(): Atmosphere & { light: DirectionalLight & { sunShadows: SunShadowRegistry | null } } {
  const light = Object.assign(new DirectionalLight(), { sunShadows: null })
  return { light, opacity: 1, update: () => {}, dispose: () => {} } as unknown as Atmosphere & { light: DirectionalLight & { sunShadows: SunShadowRegistry | null } }
}

describe('SunShadowRegistry', () => {
  it('registers, refuses a taken name with the fix, and removes', () => {
    const registry = new SunShadowRegistry()
    const listener = vi.fn()
    registry.subscribe(listener)
    const remove = registry.register(half)
    expect(registry.has('half')).toBe(true)
    expect(() => registry.register({ ...half })).toThrow('the sun shadow "half" is already registered by another plugin; remove that plugin first')
    remove()
    expect(registry.size).toBe(0)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('checks definitions', () => {
    const registry = new SunShadowRegistry()
    expect(() => registry.register({ name: '', transmittance: half.transmittance })).toThrow('non-empty `name`')
    expect(() => registry.register({ name: 'x' } as SunShadowDefinition)).toThrow('`transmittance` must be a function')
  })

  it('gives no node without shadows, one shadow as it is, and multiplies several', () => {
    const registry = new SunShadowRegistry()
    expect(registry.transmittance(inputs)).toBeNull()
    const first = float(0.5) as unknown as Node<'float'>
    const product = float(0.125) as unknown as Node<'float'>
    const multiply = vi.spyOn(first, 'mul').mockReturnValue(product as never)
    registry.register({ name: 'first', transmittance: () => first })
    expect(registry.transmittance(inputs)).toBe(first)
    const second = float(0.25) as unknown as Node<'float'>
    const read = vi.fn(() => second)
    registry.register({ name: 'second', transmittance: read })
    expect(registry.transmittance(inputs)).toBe(product)
    expect(multiply).toHaveBeenCalledWith(second)
    expect(read).toHaveBeenCalledWith(inputs)
  })

  it('leaves out a shadow that throws, naming it', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const registry = new SunShadowRegistry()
    registry.register({ name: 'broken', transmittance: () => { throw new Error('boom') } })
    registry.register(half)
    expect(registry.transmittance(inputs)).not.toBeNull()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('registerSunShadow("broken")'), expect.any(Error))
    error.mockRestore()
  })
})

describe('Earth.sunShadows', () => {
  it('hands the registry to the atmosphere light, and takes it back', () => {
    const earth = new Earth()
    const first = fakeAtmosphere()
    earth.setAtmosphere(first)
    expect(first.light.sunShadows).toBe(earth.sunShadows)
    earth.setAtmosphere(null)
    expect(first.light.sunShadows).toBeNull()
  })

  it('rebuilds the renderer shaders once at the next update when a plugin registers or removes a shadow', () => {
    const earth = new Earth()
    earth.setAtmosphere(fakeAtmosphere())
    const contextNode = { version: 0, set needsUpdate(value: boolean) { if (value) this.version++ } }
    const renderer = { getSize: (target: { set(x: number, y: number): void }) => target.set(800, 600), contextNode } as unknown as WebGPURenderer
    const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)
    earth.update(camera, renderer)
    expect(contextNode.version).toBe(0)
    const plugin = { name: 'shade', apiVersion: PLUGIN_API_VERSION, install: (context: PluginContext) => void context.registerSunShadow(half) }
    earth.addPlugin(plugin)
    expect(earth.sunShadows.ordered().map(definition => definition.name)).toEqual(['half'])
    earth.update(camera, renderer)
    earth.update(camera, renderer)
    expect(contextNode.version).toBe(1)
    earth.removePlugin(plugin)
    expect(earth.sunShadows.size).toBe(0)
    earth.update(camera, renderer)
    expect(contextNode.version).toBe(2)
  })

  it('rebuilds the renderer shaders once when an atmosphere with light shafts is set, which read the shadows', () => {
    const earth = new Earth()
    earth.setAtmosphere(Object.assign(fakeAtmosphere(), { lightShafts: true }))
    const contextNode = { version: 0, set needsUpdate(value: boolean) { if (value) this.version++ } }
    const renderer = { getSize: (target: { set(x: number, y: number): void }) => target.set(800, 600), contextNode } as unknown as WebGPURenderer
    const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)
    earth.update(camera, renderer)
    earth.update(camera, renderer)
    expect(contextNode.version).toBe(1)
  })
})
