import { DirectionalLight, PerspectiveCamera, Vector3 } from 'three'
import { vec3, vec4 } from 'three/tsl'
import type { Node, WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import { skyThroughLayers } from '../src/atmosphere/AtmosphereLight.js'
import { SkyLayerMap } from '../src/atmosphere/SkyLayerMap.js'
import type { Atmosphere } from '../src/core/Atmosphere.js'
import { Earth } from '../src/core/Earth.js'
import { createStore } from '../src/core/store.js'
import { PLUGIN_API_VERSION, type PluginContext } from '../src/plugins/plugin.js'
import { SkyLayerRegistry, type SkyLayerDefinition, type SkyLayerInputs } from '../src/plugins/skyLayers.js'

/** Matchers typed as `unknown`, as `expect.any` and `expect.closeTo` return `any`. */
const anyVector = (): unknown => expect.any(Vector3)
const closeTo = (value: number): unknown => expect.closeTo(value, 6)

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

    registry.register({
      name: 'broken',
      radiance: () => {
        throw new Error('boom')
      },
    })
    registry.register(veil)
    expect(registry.radiance(inputs)).not.toBeNull()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('registerSkyLayer("broken")'), expect.any(Error))
    error.mockRestore()
  })
})

describe('Earth.skyLayers, drawing into the sky layer map', () => {
  it('draws the layers into the atmosphere sky layer map each update, and rebuilds no shader when a plugin registers or removes one', () => {
    const earth = new Earth()
    const update = vi.fn()
    const context = {
      sunShadowMap: { update: vi.fn() },
      skyLayerMap: { update },
      sunDirection: { value: new Vector3(1, 0, 0) },
      model: { bottomRadiusKilometers: 6360 },
      followLight: () => 0,
      toAtmosphereFrameKilometers: (_value: Vector3, target: Vector3) => target.set(6362, 0, 0),
    }

    earth.setAtmosphere({
      light: new DirectionalLight(),
      context,
      opacity: 1,
      update: () => {},
      dispose: () => {},
      objectShadows: { requestFrame: null },
      store: createStore({}),
      canSetParameters: () => true,
    } as unknown as Atmosphere)
    const contextNode = {
      version: 0,
      get needsUpdate(): boolean {
        return false
      },
      set needsUpdate(value: boolean) {
        if (value) this.version++
      },
    }
    // An initialised renderer, as far as background compilation goes: the earth draws the maps only on one.
    const _pipelines = { getForRender() {}, _releasePipeline() {}, _releaseProgram() {}, dispose() {} }
    const renderer = {
      getSize: (target: { set(x: number, y: number): void }) => target.set(800, 600),
      contextNode,
      _pipelines,
      backend: { destroyPipeline() {} },
    } as unknown as WebGPURenderer
    const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)
    const plugin = { name: 'sky', apiVersion: PLUGIN_API_VERSION, install: (context: PluginContext) => void context.registerSkyLayer(veil) }

    earth.addPlugin(plugin)
    expect(earth.skyLayers.has('veil')).toBe(true)
    earth.update(camera, renderer)
    expect(update).toHaveBeenLastCalledWith(
      renderer,
      camera,
      earth.skyLayers,
      expect.objectContaining({ cameraPositionMeters: anyVector(), altitudeKilometers: closeTo(2) }),
    )
    earth.removePlugin(plugin)
    earth.update(camera, renderer)
    expect(update).toHaveBeenCalledTimes(2)
    expect(contextNode.version).toBe(0)
  })
})

describe('Earth.skyLayers, versions and the lowest layer height', () => {
  it('counts its changes in version, and gives the lowest layer height or null', () => {
    const registry = new SkyLayerRegistry()
    const remove = registry.register(veil)

    remove()
    expect(registry.version).toBe(2)
    expect(registry.altitudeKilometers()).toBeNull()
    let cloudBase = 3000

    registry.register({ ...veil, name: 'high', altitudeMeters: 8000 })
    registry.register({ ...veil, name: 'low', altitudeMeters: () => cloudBase })
    expect(registry.altitudeKilometers()).toBe(3)
    cloudBase = 9000
    expect(registry.altitudeKilometers()).toBe(8)
    expect(() => registry.register({ ...veil, name: 'bad', altitudeMeters: Number.NaN })).toThrow('`altitudeMeters` must be a finite number')
  })
})

describe('skyThroughLayers', () => {
  const sky = vec3(1, 2, 3) as unknown as Node<'vec3'>
  const positionKilometers = vec3(6378, 0, 0) as unknown as Node<'vec3'>
  const direction = vec3(0, 0, 1) as unknown as Node<'vec3'>

  it('leaves the sky as it is without a map, and composes the map over it with one', () => {
    expect(skyThroughLayers(sky, null, positionKilometers, direction)).toBe(sky)
    const map = new SkyLayerMap(new Vector3(6378137, 6378137, 6356752))

    expect(skyThroughLayers(sky, map, positionKilometers, direction)).not.toBe(sky)
    map.dispose()
  })
})
