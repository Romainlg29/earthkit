import { createStore } from '../src/core/store.js'
import { DirectionalLight, PerspectiveCamera, Vector3 } from 'three'
import { float, vec3 } from 'three/tsl'
import type { Node, WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import type { Atmosphere } from '../src/core/Atmosphere.js'
import { Earth } from '../src/core/Earth.js'
import { PLUGIN_API_VERSION, type PluginContext } from '../src/plugins/plugin.js'
import { SunShadowRegistry, type SunShadowDefinition, type SunShadowInputs } from '../src/plugins/sunShadows.js'

/** Matchers typed as `unknown`, as `expect.any` and `expect.closeTo` return `any`. */
const anyVector = (): unknown => expect.any(Vector3)
const closeTo = (value: number): unknown => expect.closeTo(value, 6)

const half: SunShadowDefinition = { name: 'half', transmittance: () => float(0.5) as unknown as Node<'float'> }

const inputs: SunShadowInputs = {
  positionKilometers: vec3(6378, 0, 0) as unknown as Node<'vec3'>,
  lightDirection: vec3(1, 0, 0) as unknown as Node<'vec3'>,
  pixelSizeKilometers: float(0.01) as unknown as Node<'float'>,
}

/** An atmosphere stand-in: its context's shadow map records what the earth draws. */
const fakeAtmosphere = () => {
  const update = vi.fn()
  const context = {
    sunShadowMap: { update },
    skyLayerMap: { update: vi.fn() },
    sunDirection: { value: new Vector3(1, 0, 0) },
    model: { bottomRadiusKilometers: 6360 },
    followLight: () => 0,
    toAtmosphereFrameKilometers: (_value: Vector3, target: Vector3) => target.set(6361, 0, 0),
  }
  const atmosphere = {
    light: new DirectionalLight(),
    context,
    opacity: 1,
    update: () => {},
    dispose: () => {},
    objectShadows: { requestFrame: null },
    store: createStore({}),
    canSetParameters: () => true,
  } as unknown as Atmosphere

  return { atmosphere, update }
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

    registry.register({
      name: 'broken',
      transmittance: () => {
        throw new Error('boom')
      },
    })
    registry.register(half)
    expect(registry.transmittance(inputs)).not.toBeNull()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('registerSunShadow("broken")'), expect.any(Error))
    error.mockRestore()
  })
})

const renderer = () => {
  const contextNode = {
    version: 0,
    get needsUpdate(): boolean {
      return false
    },
    set needsUpdate(value: boolean) {
      if (value) this.version++
    },
  }
  // An initialised renderer, as far as background compilation goes: the earth draws the map only on one.
  const _pipelines = { getForRender() {}, _releasePipeline() {}, _releaseProgram() {}, dispose() {} }
  const backend = { destroyPipeline() {} }

  return {
    renderer: {
      getSize: (target: { set(x: number, y: number): void }) => target.set(800, 600),
      contextNode,
      _pipelines,
      backend,
    } as unknown as WebGPURenderer,
    contextNode,
  }
}

describe('Earth.sunShadows', () => {
  it('draws the registry into the atmosphere shadow map each update, and rebuilds no shader when a plugin registers or removes a shadow', () => {
    const earth = new Earth()
    const { atmosphere, update } = fakeAtmosphere()

    earth.setAtmosphere(atmosphere)
    const { renderer: drawing, contextNode } = renderer()
    const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)

    earth.update(camera, drawing)
    expect(update).toHaveBeenLastCalledWith(
      drawing,
      camera,
      earth.sunShadows,
      expect.objectContaining({ cameraPositionMeters: anyVector(), sunDirection: anyVector(), altitudeKilometers: closeTo(1) }),
    )
    const plugin = { name: 'shade', apiVersion: PLUGIN_API_VERSION, install: (context: PluginContext) => void context.registerSunShadow(half) }

    earth.addPlugin(plugin)
    expect(earth.sunShadows.ordered().map(definition => definition.name)).toEqual(['half'])
    earth.update(camera, drawing)
    earth.removePlugin(plugin)
    earth.update(camera, drawing)
    expect(update).toHaveBeenCalledTimes(3)
    expect(contextNode.version).toBe(0)
  })

  it('draws no shadow on the flat map, which is unlit', () => {
    const earth = new Earth({ view: '2d' })
    const { atmosphere, update } = fakeAtmosphere()

    earth.setAtmosphere(atmosphere)
    earth.update(new PerspectiveCamera(), renderer().renderer)
    expect(update.mock.calls[0]![2]).toBeNull()
  })

  it('draws nothing before the renderer is initialised, which could not draw it', () => {
    const earth = new Earth()
    const { atmosphere, update } = fakeAtmosphere()

    earth.setAtmosphere(atmosphere)
    const uninitialised = { getSize: (target: { set(x: number, y: number): void }) => target.set(800, 600) } as unknown as WebGPURenderer

    earth.update(new PerspectiveCamera(), uninitialised)
    expect(update).not.toHaveBeenCalled()
  })
})

describe('SunShadowRegistry version and top altitude', () => {
  it('counts changes, and gives the highest top or null when any shadow has none', () => {
    const registry = new SunShadowRegistry()

    expect(registry.topAltitudeKilometers()).toBeNull()
    let cloudTop = 2000
    const removeLow = registry.register({ ...half, name: 'low', topAltitudeMeters: () => cloudTop })

    registry.register({ ...half, name: 'high', topAltitudeMeters: 1500 })
    expect(registry.version).toBe(2)
    expect(registry.topAltitudeKilometers()).toBe(2)
    cloudTop = 1000
    expect(registry.topAltitudeKilometers()).toBe(1.5)
    removeLow()
    registry.register(half)
    expect(registry.version).toBe(4)
    expect(registry.topAltitudeKilometers()).toBeNull()
    expect(() => registry.register({ ...half, name: 'bad', topAltitudeMeters: Number.NaN })).toThrow('`topAltitudeMeters` must be a finite number')
  })
})
