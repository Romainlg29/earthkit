import { Mesh, PerspectiveCamera } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Earth } from '../src/core/Earth.js'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext } from '../src/plugins/plugin.js'

const renderer = { getSize: (target: { set(x: number, y: number): void }) => target.set(800, 600) } as unknown as WebGPURenderer
const createCamera = (): PerspectiveCamera => {
  const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)

  camera.position.set(0, 0, 2e7)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()

  return camera
}
const plugin = (name: string, install: (context: PluginContext) => void | Promise<void>, extra: Partial<EarthPlugin> = {}): EarthPlugin => {
  return { name, apiVersion: PLUGIN_API_VERSION, install, ...extra }
}

afterEach(() => vi.restoreAllMocks())

describe('earth.addPlugin and removePlugin, installing and listing', () => {
  it('installs, lists and removes a plugin, undoing its registrations in reverse order', () => {
    const earth = new Earth()
    const order: string[] = []
    const object = new Mesh()
    const listener = vi.fn()
    const uninstall = vi.fn(() => order.push('uninstall'))
    const spinner = plugin(
      'spinner',
      context => {
        context.addObject(object)
        context.addEventListener('framerequest', listener)
        context.onDispose(() => order.push('first'))
        context.onDispose(() => order.push('second'))
      },
      { uninstall },
    )

    earth.addPlugin(spinner)
    expect(earth.plugins.has('spinner')).toBe(true)
    expect(earth.plugins.get('spinner')).toBe(spinner)
    expect([...earth.plugins]).toEqual([spinner])
    expect(object.parent).toBe(earth)
    listener.mockClear()
    earth.requestFrame()
    expect(listener).toHaveBeenCalledTimes(1)

    earth.removePlugin(spinner)
    expect(earth.plugins.has('spinner')).toBe(false)
    expect(object.parent).toBeNull()
    earth.requestFrame()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['second', 'first', 'uninstall'])
  })

  it('ignores adding the same plugin twice and refuses another plugin with the same name, stating the fix', () => {
    const earth = new Earth()
    const install = vi.fn()
    const first = plugin('same', install)

    earth.addPlugin(first)
    earth.addPlugin(first)
    expect(install).toHaveBeenCalledTimes(1)
    expect(() => earth.addPlugin(plugin('same', () => {}))).toThrow(/already installed on this earth: remove it first/)
  })

  it('refuses a plugin built for another API version, stating the fix', () => {
    const earth = new Earth()

    expect(() => earth.addPlugin({ name: 'future', apiVersion: PLUGIN_API_VERSION + 1, install() {} })).toThrow(
      /targets plugin API 2, this @earthkit\/globe implements 1: upgrade @earthkit\/globe/,
    )
    expect(() => earth.addPlugin({} as EarthPlugin)).toThrow(/non-empty `name`/)
  })
})

describe('earth.addPlugin and removePlugin, failed installs and removed contexts', () => {
  it('undoes a partial install when install throws, and rethrows with the plugin name', () => {
    const earth = new Earth()
    const object = new Mesh()

    expect(() =>
      earth.addPlugin(
        plugin('broken', context => {
          context.addObject(object)

          throw new Error('no WebGPU device')
        }),
      ),
    ).toThrow('Plugin "broken" failed to install: no WebGPU device')
    expect(object.parent).toBeNull()
    expect(earth.plugins.has('broken')).toBe(false)
  })

  it('refuses context calls after removal', () => {
    const earth = new Earth()
    let saved: PluginContext | null = null
    const keeper = plugin('keeper', context => void (saved = context))

    earth.addPlugin(keeper)
    earth.removePlugin('keeper')
    expect(() => saved!.onUpdate(() => {})).toThrow(/called context.onUpdate after it was removed/)
  })

  it('removes an object early through the function addObject returns', () => {
    const earth = new Earth()
    const object = new Mesh()
    let remove = () => {}

    earth.addPlugin(plugin('early', context => void (remove = context.addObject(object))))
    remove()
    expect(object.parent).toBeNull()
    earth.removePlugin('early')
    expect(object.parent).toBeNull()
  })
})

describe('earth.addPlugin and removePlugin, asynchronous installs and nested plugins', () => {
  it('does not report an error when an asynchronous install settles after its plugin was removed and added again', async () => {
    const earth = new Earth()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const errors: string[] = []

    earth.addEventListener('pluginerror', event => errors.push(event.pluginName))
    const objects: Mesh[] = []
    const waiter = plugin('waiter', async context => {
      await Promise.resolve()
      const object = new Mesh()

      objects.push(object)
      context.addObject(object) // throws on the first, removed, installation
    })

    earth.addPlugin(waiter)
    earth.removePlugin(waiter)
    earth.addPlugin(waiter) // StrictMode's mount, unmount, mount
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })
    expect(errors).toEqual([])
    expect(error).not.toHaveBeenCalled()
    expect(earth.plugins.has('waiter')).toBe(true)
    expect(earth.inspect().plugins.waiter?.ready).toBe(true)
    expect(objects.at(-1)?.parent).toBe(earth)
  })

  it("stops a plugin's other callbacks once one of them removed it", () => {
    const earth = new Earth()
    const second = vi.fn()

    earth.addPlugin(
      plugin('quitter', context => {
        context.onUpdate(() => void earth.removePlugin('quitter'))
        context.onUpdate(second)
      }),
    )
    earth.update(createCamera(), renderer, 0.016)
    expect(second).not.toHaveBeenCalled()
    expect(earth.plugins.has('quitter')).toBe(false)
  })

  it('lets a plugin install another plugin from its install', () => {
    const earth = new Earth()
    const inner = plugin('inner', () => {})

    earth.addPlugin(plugin('outer', () => earth.addPlugin(inner)))
    expect([...earth.plugins].map(installed => installed.name)).toEqual(['outer', 'inner'])
  })
})

describe('earth.addPlugin and removePlugin, disposing', () => {
  it('removes every plugin, last installed first, on dispose', () => {
    const earth = new Earth()
    const order: string[] = []

    earth.addPlugin(plugin('a', () => {}, { uninstall: () => order.push('a') }))
    earth.addPlugin(plugin('b', () => {}, { uninstall: () => order.push('b') }))
    earth.dispose()
    expect(order).toEqual(['b', 'a'])
    expect(earth.plugins.size).toBe(0)
  })
})

describe('Earth.update frame timing', () => {
  it('keeps the frame clock in sync across explicit deltas and measures through update listeners', () => {
    const earth = new Earth()
    const camera = createCamera()
    const deltas: number[] = []
    let now = 0

    vi.spyOn(performance, 'now').mockImplementation(() => now)
    earth.addPlugin(
      plugin('clock', context =>
        context.onUpdate(frame => {
          deltas.push(frame.deltaSeconds)
        }),
      ),
    )
    earth.addEventListener('update', () => {
      now += 0.25
    })

    earth.update(camera, renderer)
    now = 16
    earth.update(camera, renderer)
    now = 40
    earth.update(camera, renderer, 0)
    now = 50
    earth.update(camera, renderer)

    expect(deltas).toEqual([0, 0.016, 0, 0.01])
    expect(earth.inspect().updateMilliseconds).toBe(0.25)
  })
})

describe('plugin frames, loading and inspection, onUpdate callbacks', () => {
  it('runs onUpdate callbacks each frame and asks for another frame when one returns true', () => {
    const earth = new Earth()
    const camera = createCamera()
    const frames: number[] = []
    let animate = true

    earth.addPlugin(
      plugin('animator', context =>
        context.onUpdate(frame => {
          frames.push(frame.deltaSeconds)
          expect(frame.earth).toBe(earth)
          expect(frame.camera).toBe(camera)

          return animate
        }),
      ),
    )
    expect(earth.update(camera, renderer, 0.016)).toBe(true)
    animate = false
    earth.update(camera, renderer, 0.016)
    expect(earth.update(camera, renderer, 0.016)).toBe(false)
    expect(frames).toEqual([0.016, 0.016, 0.016])
  })

  it('reports an onUpdate error without breaking the frame', () => {
    const earth = new Earth()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    earth.addPlugin(
      plugin('thrower', context =>
        context.onUpdate(() => {
          throw new Error('boom')
        }),
      ),
    )
    expect(() => earth.update(createCamera(), renderer, 0.016)).not.toThrow()
    expect(error.mock.calls[0]?.[0]).toMatch(/Plugin "thrower": an onUpdate callback threw/)
  })
})

describe('plugin frames, loading and inspection, asynchronous installs', () => {
  it('holds idle while an asynchronous install or a tracked promise is pending', async () => {
    const earth = new Earth()
    let finishInstall = () => {}
    let finishLoad = () => {}

    earth.addPlugin(
      plugin('loader', async context => {
        context.trackLoading(
          new Promise<void>(resolve => {
            finishLoad = resolve
          }),
        )
        await new Promise<void>(resolve => {
          finishInstall = resolve
        })
      }),
    )
    expect(earth.plugins.loading).toBe(true)
    expect(earth.inspect().plugins.loader?.ready).toBe(false)
    finishInstall()
    await Promise.resolve()
    await Promise.resolve()
    expect(earth.inspect().plugins.loader?.ready).toBe(true)
    expect(earth.plugins.loading).toBe(true)
    finishLoad()
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })
    expect(earth.plugins.loading).toBe(false)
  })

  it('removes a plugin whose asynchronous install rejects, and fires pluginerror', async () => {
    const earth = new Earth()

    vi.spyOn(console, 'error').mockImplementation(() => {})
    const object = new Mesh()
    const errors: string[] = []

    earth.addEventListener('pluginerror', event => errors.push(event.pluginName))
    earth.addPlugin(
      plugin('rejecter', context => {
        context.addObject(object)

        return Promise.reject(new Error('module failed to load'))
      }),
    )
    await new Promise(resolve => {
      setTimeout(resolve, 0)
    })
    expect(errors).toEqual(['rejecter'])
    expect(earth.plugins.has('rejecter')).toBe(false)
    expect(object.parent).toBeNull()
  })
})

describe('plugin frames, loading and inspection, earth.inspect', () => {
  it('reports each plugin in earth.inspect() as plain JSON', () => {
    const earth = new Earth()

    earth.addPlugin(plugin('reporter', () => {}, { inspect: () => ({ shapes: 3 }) }))
    const inspection = earth.inspect().plugins

    expect(inspection).toEqual({ reporter: { apiVersion: 1, ready: true, updateMilliseconds: 0, details: { shapes: 3 } } })
    // The browser checks read the inspection as JSON, so it must survive that round trip
    // oxlint-disable-next-line unicorn/prefer-structured-clone
    expect(JSON.parse(JSON.stringify(inspection))).toEqual(inspection)
  })
})
