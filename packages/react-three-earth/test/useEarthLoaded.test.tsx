// @vitest-environment happy-dom
import { act, createElement, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'

import type { Earth } from '../src/core/Earth.js'
import { createStore } from '../src/core/store.js'
import { EarthContext } from '../src/react/context.js'
import { useEarthLoaded } from '../src/react/index.js'

// React's act() needs this flag outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** An earth that loads when `finish` is called: `loaded` and the same `whenLoaded` promise as the real one. */
const fakeEarth = () => {
  let finish = (): void => {}
  const promise = new Promise<void>(resolve => {
    finish = resolve
  })
  const listeners = new Set<() => void>()
  const earth: Record<string, unknown> & { loaded: boolean } = {
    store: undefined,
    loaded: false,
    whenLoaded: () => promise,
    addEventListener: (_type: 'load', listener: () => void) => void listeners.add(listener),
    removeEventListener: (_type: 'load', listener: () => void) => void listeners.delete(listener),
  }

  earth.store = createStore({ instance: earth })
  const load = async (): Promise<void> => {
    earth.loaded = true
    for (const listener of listeners) listener()

    finish()
    await promise
  }

  return { earth: earth as unknown as Earth, load }
}

const Status = () => {
  return createElement('span', null, useEarthLoaded() ? 'loaded' : 'loading')
}

const Suspended = () => {
  useEarthLoaded({ suspend: true })

  return createElement('span', null, 'ready')
}

describe('useEarthLoaded', () => {
  it('turns true on load', async () => {
    const { earth, load } = fakeEarth()
    const container = document.createElement('div')
    const root = createRoot(container)

    await act(() => Promise.resolve(root.render(createElement(EarthContext, { value: earth }, createElement(Status)))))
    expect(container.textContent).toBe('loading')
    await act(load)
    expect(container.textContent).toBe('loaded')
    root.unmount()
  })

  it('suspends until load with { suspend: true }', async () => {
    const { earth, load } = fakeEarth()
    const container = document.createElement('div')
    const root = createRoot(container)
    const tree = createElement(EarthContext, { value: earth }, createElement(Suspense, { fallback: 'waiting' }, createElement(Suspended)))

    await act(() => Promise.resolve(root.render(tree)))
    expect(container.textContent).toBe('waiting')
    await act(load)
    expect(container.textContent).toBe('ready')
    root.unmount()
  })
})
