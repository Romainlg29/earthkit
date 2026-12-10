// @vitest-environment happy-dom
import { act, createElement, StrictMode, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { PerspectiveCamera } from 'three'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import { Earth } from '../src/core/Earth.js'
import { createStore, shallowEqual } from '../src/core/store.js'
import { EarthContext, useEarth, useEarthView } from '../src/react/context.js'
import { useStore } from '../src/react/useStore.js'

/** Exposes the frame loop's store step, which `update` runs after the camera and the events. */
class TestEarth extends Earth {
  syncForTest(cameraMoved = false): void {
    this.syncStores(cameraMoved)
  }
}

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

describe('createStore', () => {
  it('merges, notifies on change only, and unsubscribes', () => {
    const store = createStore({ a: 1, b: 2 })
    const calls: number[] = []
    const stop = store.subscribe(state => calls.push(state.a))
    store.setState({ a: 1 })
    store.setState(state => ({ b: state.b }))
    expect(calls).toEqual([])
    store.setState({ a: 3 })
    expect(store.getState()).toEqual({ a: 3, b: 2 })
    stop()
    store.setState({ a: 4 })
    expect(calls).toEqual([3])
  })

  it('compares one level deep', () => {
    expect(shallowEqual([1, 'a'], [1, 'a'])).toBe(true)
    expect(shallowEqual([1], [1, 2])).toBe(false)
    expect(shallowEqual({ a: 1 }, { a: 1 })).toBe(true)
    expect(shallowEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false)
    expect(shallowEqual({ a: {} }, { a: {} })).toBe(false)
    expect(shallowEqual(new Map(), new Map())).toBe(false)
  })
})

describe('useStore render counts', () => {
  it('does not render a component again when a field it did not pick changes', () => {
    const store = createStore({ count: 0, label: 'a' })
    let renders = 0
    let shown = 0
    const Count = () => {
      renders++
      shown = useStore(store, state => state.count)
      return null
    }
    mount(createElement(Count))
    expect(renders).toBe(1)
    act(() => store.setState({ label: 'b' }))
    expect(renders).toBe(1)
    act(() => store.setState({ count: 1 }))
    expect(renders).toBe(2)
    expect(shown).toBe(1)
  })

  it('takes inline tuple selectors without looping, and renders only when an item changed', () => {
    const store = createStore({ mode: 'point', setMode: (_mode: string) => {}, other: 0 })
    let renders = 0
    let seen = ''
    const Mode = () => {
      renders++
      const [mode] = useStore(store, state => [state.mode, state.setMode] as const)
      const { mode: sameMode } = useStore(store, state => ({ mode: state.mode }))
      seen = mode + sameMode
      return null
    }
    mount(createElement(StrictMode, null, createElement(Mode)))
    const rendersAfterMount = renders
    act(() => store.setState({ other: 1 }))
    expect(renders).toBe(rendersAfterMount)
    act(() => store.setState({ mode: 'line' }))
    expect(seen).toBe('lineline')
    // One render for the tuple and the object selector together; StrictMode doubles it.
    expect(renders).toBe(rendersAfterMount + 2)
  })
})

describe('useEarth and useEarthView', () => {
  const setup = () => {
    const earth = new TestEarth()
    const counts = { state: 0, zoom: 0, instance: 0 }
    let instance: Earth | null = null
    const Probe = () => {
      counts.state++
      useEarth(state => state.loaded)
      return null
    }
    const Zoom = () => {
      counts.zoom++
      useEarthView(view => view.zoom)
      return null
    }
    const Instance = () => {
      counts.instance++
      instance = useEarth()
      return null
    }
    mount(createElement(EarthContext.Provider, { value: earth }, createElement(Probe), createElement(Zoom), createElement(Instance)))
    return { earth, counts, instance: () => instance }
  }

  it('returns the instance without a selector', () => {
    const { earth, instance } = setup()
    expect(instance()).toBe(earth)
  })

  it('renders nothing on idle frames', () => {
    const { earth, counts } = setup()
    const before = { ...counts }
    act(() => {
      for (let frame = 0; frame < 20; frame++) earth.syncForTest(false)
    })
    expect(counts).toEqual(before)
  })

  it('renders only the components whose picked field changed', () => {
    const { earth, counts } = setup()
    const before = { ...counts }
    act(() => earth.viewStore.setState({ longitudeDegrees: 5, ready: true }))
    expect(counts).toEqual(before)
    act(() => earth.viewStore.setState({ zoom: 3 }))
    expect(counts.zoom).toBe(before.zoom + 1)
    expect(counts.state).toBe(before.state)
    act(() => earth.setView('2d', { durationSeconds: 0 }))
    act(() => earth.syncForTest(false))
    expect(earth.store.getState().viewMode).toBe('2d')
    expect(counts.state).toBe(before.state)
    expect(counts.instance).toBe(before.instance)
  })

  it('does not render useEarth() callers when the store changes', () => {
    const { earth, counts } = setup()
    const before = counts.instance
    act(() => earth.store.setState({ loaded: true, idle: true, viewMorph: 0.5 }))
    expect(counts.instance).toBe(before)
  })
})

describe('the view store on a placed camera', () => {
  const placed = () => {
    const earth = new TestEarth()
    const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)
    earth.camera.setCamera(camera)
    earth.camera.setViewportSize(800, 600)
    earth.camera.jumpTo({ longitudeDegrees: 10, latitudeDegrees: 45, zoom: 8, headingDegrees: 0, pitchDegrees: -90 })
    camera.updateMatrixWorld()
    let renders = 0
    const Zoom = () => {
      renders++
      useEarthView(view => Math.round(view.zoom))
      return null
    }
    mount(createElement(EarthContext.Provider, { value: earth }, createElement(Zoom)))
    return { earth, camera, renders: () => renders }
  }

  it('writes once when the camera moves, and renders the zoom probe', () => {
    const { earth, renders } = placed()
    let writes = 0
    earth.viewStore.subscribe(() => writes++)
    const before = renders()
    act(() => earth.syncForTest(true))
    expect(writes).toBe(1)
    expect(earth.viewStore.getState().ready).toBe(true)
    expect(Math.round(earth.viewStore.getState().zoom)).toBe(8)
    expect(renders()).toBeGreaterThan(before)
    act(() => earth.syncForTest(true))
    expect(writes).toBe(1)
  })

  it('writes nothing on still frames', () => {
    const { earth } = placed()
    act(() => earth.syncForTest(true))
    let writes = 0
    earth.viewStore.subscribe(() => writes++)
    act(() => {
      for (let frame = 0; frame < 20; frame++) earth.syncForTest(false)
    })
    expect(writes).toBe(0)
  })

  it('reads no view while nobody listens, and catches up when someone does', () => {
    const earth = new TestEarth()
    const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)
    earth.camera.setCamera(camera)
    earth.camera.setViewportSize(800, 600)
    earth.camera.jumpTo({ longitudeDegrees: 10, latitudeDegrees: 45, zoom: 8, headingDegrees: 0, pitchDegrees: -90 })
    camera.updateMatrixWorld()
    earth.syncForTest(true)
    expect(earth.viewStore.getState().ready).toBe(false)
    const stop = earth.viewStore.subscribe(() => {})
    earth.syncForTest(false)
    expect(earth.viewStore.getState().ready).toBe(true)
    stop()
  })
})
