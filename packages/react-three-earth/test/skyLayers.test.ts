import { PerspectiveCamera } from 'three'
import { vec3, vec4 } from 'three/tsl'
import type { Node, WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import { Earth } from '../src/core/Earth.js'
import { PLUGIN_API_VERSION, type PluginContext } from '../src/plugins/plugin.js'
import { SkyLayerRegistry, type SkyLayerDefinition, type SkyLayerInputs } from '../src/plugins/skyLayers.js'

const veil: SkyLayerDefinition = { name: 'veil', radiance: () => vec4(0.1, 0.1, 0.1, 0.5) as unknown as Node<'vec4'> }

const inputs: SkyLayerInputs = {
  positionKilometers: vec3(6378, 0, 0) as unknown as Node<'vec3'>,
  direction: vec3(1, 0, 0) as unknown as Node<'vec3'>,
}

describe('SkyLayerRegistry', () => {
  it('registers, refuses a taken name with the fix, and removes', () => {
    const registry = new SkyLayerRegistry()
    const listener = vi.fn()
    registry.subscribe(listener)
    const remove = registry.register(veil)
    expect(registry.has('veil')).toBe(true)
    expect(() => registry.register({ ...veil })).toThrow('the sky layer "veil" is already registered by another plugin; remove that plugin first')
    remove()
    expect(registry.size).toBe(0)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('checks definitions', () => {
    const registry = new SkyLayerRegistry()
    expect(() => registry.register({ name: '', radiance: veil.radiance })).toThrow('non-empty `name`')
    expect(() => registry.register({ name: 'x' } as SkyLayerDefinition)).toThrow('`radiance` must be a function')
  })

  it('gives no node without layers, one layer as it is, and composes several front to back', () => {
    const registry = new SkyLayerRegistry()
    expect(registry.radiance(inputs)).toBeNull()
    const first = vec4(0.1, 0.1, 0.1, 0.5) as unknown as Node<'vec4'>
    registry.register({ name: 'first', radiance: () => first })
    expect(registry.radiance(inputs)).toBe(first)
    const read = vi.fn(() => vec4(0.2, 0.2, 0.2, 0.25) as unknown as Node<'vec4'>)
    registry.register({ name: 'second', radiance: read })
    const composed = registry.radiance(inputs)
    expect(composed).not.toBe(first)
    expect(composed).not.toBeNull()
    expect(read).toHaveBeenCalledWith(inputs)
  })

  it('leaves out a layer that throws, naming it', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const registry = new SkyLayerRegistry()
    registry.register({ name: 'broken', radiance: () => { throw new Error('boom') } })
    registry.register(veil)
    expect(registry.radiance(inputs)).not.toBeNull()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('registerSkyLayer("broken")'), expect.any(Error))
    error.mockRestore()
  })
})

describe('Earth.skyLayers', () => {
  it('rebuilds the renderer shaders once at the next update when a plugin registers or removes a layer, without an atmosphere too', () => {
    const earth = new Earth()
    const contextNode = { version: 0, set needsUpdate(value: boolean) { if (value) this.version++ } }
    const renderer = { getSize: (target: { set(x: number, y: number): void }) => target.set(800, 600), contextNode } as unknown as WebGPURenderer
    const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)
    earth.update(camera, renderer)
    expect(contextNode.version).toBe(0)
    const plugin = { name: 'sky', apiVersion: PLUGIN_API_VERSION, install: (context: PluginContext) => void context.registerSkyLayer(veil) }
    earth.addPlugin(plugin)
    expect(earth.inspect().skyLayers).toEqual(['veil'])
    earth.update(camera, renderer)
    earth.update(camera, renderer)
    expect(contextNode.version).toBe(1)
    earth.removePlugin(plugin)
    expect(earth.skyLayers.size).toBe(0)
    earth.update(camera, renderer)
    expect(contextNode.version).toBe(2)
  })
})
