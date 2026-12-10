// @vitest-environment happy-dom
import { act, Activity, createElement, StrictMode, useLayoutEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useInstance } from '../src/react/useInstance.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class Thing {
  disposeCount = 0
  dispose() {
    this.disposeCount++
  }
}

const roots = new Set<ReturnType<typeof createRoot>>()
const activity = (mode: 'visible' | 'hidden', child: ReactNode) => createElement(Activity as unknown as (props: { mode: string }) => ReactNode, { mode }, child)
const flushMicrotasks = () =>
  act(() => {
    return Promise.resolve()
  })
const render = (element: ReactNode) => {
  const root = createRoot(document.createElement('div'))

  roots.add(root)
  act(() => root.render(element))

  return root
}
const setup = () => {
  const created: Thing[] = []
  const seen: Thing[] = []
  const Probe = ({ id = 0 }: { id?: number }) => {
    const thing = useInstance(() => {
      const next = new Thing()

      created.push(next)

      return next
    }, [id])

    seen.push(thing)

    return null
  }

  return { created, seen, Probe }
}

afterEach(() => {
  for (const root of roots) act(() => root.unmount())

  roots.clear()
})

describe('useInstance, making and disposing instances', () => {
  it('makes one instance, available in the first render, and keeps it across renders', () => {
    const { created, seen, Probe } = setup()
    const root = render(createElement(Probe))

    act(() => root.render(createElement(Probe)))
    expect(created).toHaveLength(1)
    expect(new Set(seen).size).toBe(1)
  })

  it('disposes the instance once when the component unmounts', async () => {
    const { created, Probe } = setup()
    const root = render(createElement(Probe))

    act(() => root.unmount())
    roots.delete(root)
    await flushMicrotasks()
    expect(created[0]!.disposeCount).toBe(1)
  })

  it('disposes the old instance and makes a new one when the dependencies change', async () => {
    const { created, Probe } = setup()
    const root = render(createElement(Probe, { id: 1 }))

    act(() => root.render(createElement(Probe, { id: 2 })))
    await flushMicrotasks()
    expect(created).toHaveLength(2)
    expect(created[0]!.disposeCount).toBe(1)
    expect(created[1]!.disposeCount).toBe(0)
  })

  it('under StrictMode keeps one live instance through the double mount, then disposes it exactly once', async () => {
    const { created, seen, Probe } = setup()
    const root = render(createElement(StrictMode, null, createElement(Probe)))

    await flushMicrotasks()
    const kept = seen.at(-1)!

    expect(kept.disposeCount).toBe(0)
    // StrictMode renders twice and keeps one result; the other was never connected to anything.
    expect(created.filter(thing => thing.disposeCount > 0)).toHaveLength(0)
    act(() => root.unmount())
    roots.delete(root)
    await flushMicrotasks()
    expect(kept.disposeCount).toBe(1)
  })
})

describe('useInstance, child cleanups, hidden subtrees and custom dispose', () => {
  it('lets a child effect cleanup still use the instance when the parent unmounts', async () => {
    const calls: number[] = []
    const Child = ({ thing }: { thing: Thing }) => {
      useLayoutEffect(() => () => void calls.push(thing.disposeCount), [thing])

      return null
    }
    const Parent = () => {
      const thing = useInstance(() => new Thing(), [])

      return createElement(Child, { thing })
    }
    const root = render(createElement(Parent))

    act(() => root.unmount())
    roots.delete(root)
    await flushMicrotasks()
    expect(calls).toEqual([0])
  })

  it('makes a new instance when a hidden subtree is shown again after its instance was disposed', async () => {
    const { created, seen, Probe } = setup()
    const root = render(activity('visible', createElement(Probe)))

    await flushMicrotasks()
    act(() => root.render(activity('hidden', createElement(Probe))))
    await flushMicrotasks()
    expect(created[0]!.disposeCount).toBe(1)
    act(() => root.render(activity('visible', createElement(Probe))))
    await flushMicrotasks()
    expect(created).toHaveLength(2)
    expect(seen.at(-1)).toBe(created[1])
    expect(created[1]!.disposeCount).toBe(0)
  })

  it('uses a custom dispose', async () => {
    const dispose = vi.fn()
    const Probe = () => {
      useInstance(() => ({}), [], dispose)

      return null
    }
    const root = render(createElement(Probe))

    act(() => root.unmount())
    roots.delete(root)
    await flushMicrotasks()
    expect(dispose).toHaveBeenCalledOnce()
  })
})
