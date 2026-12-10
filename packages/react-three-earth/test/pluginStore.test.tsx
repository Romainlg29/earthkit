// @vitest-environment happy-dom
import { act, createElement, StrictMode, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import { Earth } from '../src/core/Earth.js'
import { PLUGIN_API_VERSION, type StatefulPlugin } from '../src/plugins/plugin.js'
import { createPluginStore } from '../src/react/createPluginStore.js'
import { EarthContext } from '../src/react/context.js'

interface CounterState {
  count: number
  label: string
}

class Counter implements StatefulPlugin<CounterState> {
  readonly name = 'counter'
  readonly apiVersion = PLUGIN_API_VERSION
  protected state: CounterState = { count: 0, label: 'a' }
  protected readonly listeners = new Set<(state: CounterState) => void>()
  getState = () => this.state
  subscribe = (listener: (state: CounterState) => void) => {
    this.listeners.add(listener)

    return () => void this.listeners.delete(listener)
  }

  set(change: Partial<CounterState>) {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener(this.state)
  }

  install() {}
}

const { Provider, usePluginStore } = createPluginStore({
  name: 'Counter',
  create: (_options: { start?: number }) => new Counter(),
  actions: counter => ({ increment: () => counter.set({ count: counter.getState().count + 1 }) }),
})

let root: Root | null = null

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
})
const mount = (element: ReactNode): void => {
  root = createRoot(document.createElement('div'))
  act(() => root!.render(element))
}

describe('createPluginStore', () => {
  it('installs the plugin once, serves its state with actions, and renders only for what a selector picked', () => {
    const earth = new Earth()
    let counter: Counter | null = null
    let renders = 0
    let seen = ''
    const Reader = () => {
      renders++
      const [count, increment] = usePluginStore(state => [state.count, state.increment] as const)

      counter = usePluginStore()
      seen = String(count)
      void increment

      return null
    }

    mount(createElement(StrictMode, null, createElement(EarthContext.Provider, { value: earth }, createElement(Provider, { start: 1 }, createElement(Reader)))))
    expect(earth.plugins.has('counter')).toBe(true)
    expect(earth.plugins.get('counter')).toBe(counter)
    const rendersAfterMount = renders

    act(() => counter!.set({ label: 'b' }))
    expect(renders).toBe(rendersAfterMount)
    act(() => counter!.set({ count: 5 }))
    expect(seen).toBe('5')
  })

  it('removes the plugin at unmount and states the fix outside a provider', () => {
    const earth = new Earth()

    mount(createElement(EarthContext.Provider, { value: earth }, createElement(Provider, {})))
    expect(earth.plugins.has('counter')).toBe(true)
    act(() => root!.unmount())
    root = null
    expect(earth.plugins.has('counter')).toBe(false)

    const Orphan = () => {
      usePluginStore()

      return null
    }

    expect(() => mount(createElement(Orphan))).toThrow(/useCounter: call it inside <CounterProvider>/)
  })
})
